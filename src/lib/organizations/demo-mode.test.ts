// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { organizationAiSchema } from './ai-policy';
import { organizationDemoInteractionPolicy, templateGenerationPermissions, withTeacherOrganizationAi } from './ai-context';
import { planOrganizationProviderImport } from './provider-transfer';
import { withOrganizationMediaPermissions } from './media-policy';
import { organizationConnectionModel } from './provider-options';
import { AiConfigTransferSchema } from '@/lib/teacher/ai-config-transfer';
import { decodeProviderSecret, encodeProviderSecret } from '@/lib/security/provider-secret';
import { exportOrganizationProviders, importOrganizationProviders, updateOrganization } from './service';

const db = vi.hoisted(() => ({ classroomTemplate: { findUnique: vi.fn() }, user: { findUnique: vi.fn() }, organization: {
  findUnique: vi.fn(), updateMany: vi.fn(),
} }));
vi.mock('@/lib/db/client', () => ({ prisma: db, isDatabaseConfigured: () => true }));

describe('organization course demo mode', () => {
  it('keeps concurrent teacher requests isolated and treats existing settings as off', async () => {
    db.user.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, role: 'TEACHER', status: 'ACTIVE',
      organization: { id: where.id, version: 1, name: where.id, aiSettings: where.id === 'demo' ? { demoMode: true } : {} } }));
    const teachers = Array.from({ length: 10 }, (_, i) => i % 2 ? 'demo' : 'ordinary');
    const pins = await Promise.all(teachers.map(id => withTeacherOrganizationAi(id, async () => {
      await new Promise(resolve => setImmediate(resolve));
      return organizationDemoInteractionPolicy();
    })));
    expect(pins).toEqual(teachers.map(id => id === 'demo' ? 'single-best-page-v1' : undefined));
    expect(organizationDemoInteractionPolicy()).toBeUndefined();
  });

  it('uses an authorized template owner’s organization when an administrator starts the course', async () => {
    vi.stubEnv('JWT_SECRET', 'organization-demo-test-key-for-a-local-fixture');
    try {
      db.classroomTemplate.findUnique.mockResolvedValue({ owner: { organization: { aiSettings: { demoMode: true } } } });
      expect(await templateGenerationPermissions('school-course')).toEqual({ demoInteractionPolicy: 'single-best-page-v1', whiteboardAllowed: false });
      db.classroomTemplate.findUnique.mockResolvedValue({ owner: { organization: null } });
      expect(await templateGenerationPermissions('independent-course')).toEqual({ demoInteractionPolicy: undefined, whiteboardAllowed: true });
    } finally { vi.unstubAllEnvs(); }
  });

  it('locks only the whiteboard even for a teacher requesting interaction with the board enabled', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'teacher', role: 'TEACHER', status: 'ACTIVE',
      organization: { id: 'school', version: 1, name: 'school', aiSettings: { whiteboardAllowed: false } } });
    const requested = { generationMode: 'deep-interaction', enableTTS: false, enableInteractiveWhiteboard: true };
    await withTeacherOrganizationAi('teacher', () => {
      expect(organizationDemoInteractionPolicy()).toBeUndefined();
      expect(withOrganizationMediaPermissions(requested)).toMatchObject({ generationMode: 'deep-interaction', enableInteractiveWhiteboard: false });
    });
    expect(withOrganizationMediaPermissions(requested).enableInteractiveWhiteboard).toBe(true);
  });

  it('round-trips the official wire model and re-encrypts a credential for the receiving organization', async () => {
    vi.stubEnv('PROVIDER_CONFIG_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
    try {
      const key = 'offline-test-credential';
      const encryptedKey = encodeProviderSecret(key, 'organization:source:providers:deepseek');
      db.organization.findUnique.mockResolvedValueOnce({ aiSettings: { providers: { providers: {
        providerId: 'deepseek', enabled: true, baseUrl: '', model: 'deepseek-v4.1-flash-1017', encryptedKey,
      } } } });
      const providers = await exportOrganizationProviders('source');
      const file = AiConfigTransferSchema.parse(JSON.parse(JSON.stringify({ format: 'coteach-ai-provider-config',
        version: 1, exportedAt: new Date().toISOString(), providers })));
      expect(file.providers[0].entry.defaultModel).toBe('deepseek-flash');
      expect(organizationConnectionModel('providers', 'deepseek', 'deepseek-v4.1-flash-1017', 'https://campus.example/v1')).toBe('deepseek-v4.1-flash-1017');
      db.organization.findUnique.mockResolvedValueOnce({ version: 5, aiSettings: { whiteboardAllowed: false } });
      db.organization.updateMany.mockResolvedValueOnce({ count: 1 });
      await importOrganizationProviders('target', 5, planOrganizationProviderImport(file));
      const ai = db.organization.updateMany.mock.lastCall![0].data.aiSettings;
      expect(ai.whiteboardAllowed).toBe(false);
      expect(ai.providers.providers.model).toBe('deepseek-flash');
      expect(decodeProviderSecret(ai.providers.providers.encryptedKey, 'organization:target:providers:deepseek')).toBe(key);
    } finally { vi.unstubAllEnvs(); }
  });

  it('updates only the selected organization and preserves provider settings with a version check', async () => {
    const settings = organizationAiSchema.parse({ providers: { tts: { enabled: true, providerId: 'qwen-tts',
      baseUrl: '', model: 'test', encryptedKey: 'fixture-only' } } });
    db.organization.findUnique.mockResolvedValue({ version: 3, aiSettings: settings });
    db.organization.updateMany.mockResolvedValue({ count: 1 });
    await updateOrganization('org-a', { action: 'demo-mode', enabled: true, version: 3 });
    expect(db.organization.updateMany).toHaveBeenCalledWith({ where: { id: 'org-a', version: 3 },
      data: { aiSettings: { ...settings, demoMode: true }, version: { increment: 1 } } });
    db.organization.updateMany.mockResolvedValue({ count: 0 });
    await expect(updateOrganization('org-a', { action: 'demo-mode', enabled: false, version: 3 }))
      .rejects.toMatchObject({ code: 'ORGANIZATION_CONFLICT' });
  });
});
