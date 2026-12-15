import { ArrowLeft, ArrowRight, Building2, Check, ChevronDown, ChevronUp, ClipboardCheck, KeyRound } from "lucide-react";
import { Select } from "radix-ui";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { PASSWORD_LENGTH_HINT, PASSWORD_MAX_LENGTH } from "@/lib/auth/password-policy";
import { TEACHER_USERNAME_HINT, TeacherRegistrationSchema, TeacherUsernameSchema } from "@/lib/auth/teacher-registration";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { RegistrationField } from "./registration-field";
import { RegistrationRequestError, registerCheckPath, registerPath, sendRegistrationRequest, type TeacherApplication } from "./registration-request";
import styles from "./registration.module.css";

type Organization = { id: string; name: string; acceptsJoinKey: boolean };
type Step = "organization" | "profile";
type Field = "username" | "displayName" | "school" | "contact" | "password" | "confirmPassword";
type UsernameCheck = { username: string; availability: "checking" | "available" | "taken" | "unavailable" };
const initialProfile = { displayName: "", school: "", contact: "", password: "", confirmPassword: "" };
const refreshOrganizationCodes = ["ORGANIZATION_REQUIRED", "ORGANIZATION_NOT_FOUND", "ORGANIZATION_KEY_DISABLED"];
const takenUsernameMessage = "该账号已被使用，请换一个。";
const usernameFeedback = { checking: "正在检查账号…", available: "账号可用", unavailable: "暂时无法检查，提交时将再次验证。" };

export function RegistrationForm({ username, onUsernameChange, busy, onBusyChange, onRegistered }: {
  username: string;
  onUsernameChange: (value: string) => void;
  busy: boolean;
  onBusyChange: (value: boolean) => void;
  onRegistered: (application: TeacherApplication, username: string) => void;
}) {
  const [step, setStep] = useState<Step>("organization");
  const [service, setService] = useState({ loading: true, available: false, message: "" });
  const [retry, setRetry] = useState(0);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [preferReview, setPreferReview] = useState(false);
  const [joinKey, setJoinKey] = useState("");
  const [keyError, setKeyError] = useState("");
  const [error, setError] = useState("");
  const [profile, setProfile] = useState(initialProfile);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [usernameCheck, setUsernameCheck] = useState<UsernameCheck | null>(null);
  const organizationFieldId = useId();
  const steps = useRef<HTMLOListElement>(null);
  const focusNextStep = useRef(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const selectedOrganization = organizations.find(({ id }) => id === organizationId);
  const byKey = Boolean(selectedOrganization?.acceptsJoinKey && !preferReview);
  const organization = {
    ...(organizationId ? { organizationId } : {}),
    ...(byKey ? { joinKey: joinKey.trim() } : {}),
  };
  const normalizedUsername = TeacherUsernameSchema.safeParse(username).data;
  const availability = usernameCheck?.username === normalizedUsername ? usernameCheck?.availability : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void boundedFetch(registerPath, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        const choices: Organization[] = Array.isArray(data?.organizations) ? data.organizations : [];
        setOrganizations(choices);
        setOrganizationId((current) => choices.some(({ id }) => id === current) ? current : "");
        setService({
          loading: false,
          available: response.ok && data?.available === true,
          message: data?.message || "注册服务暂时不可用，请稍后重试。",
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setService({ loading: false, available: false, message: "无法连接注册服务，请重试。" });
      });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    if (step !== "profile" || !normalizedUsername || busy) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setUsernameCheck({ username: normalizedUsername, availability: "checking" });
      try {
        const result = await sendRegistrationRequest<{ available: boolean }>(
          registerCheckPath, { action: "username", username: normalizedUsername }, { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setUsernameCheck({ username: normalizedUsername, availability: result.available === true ? "available" : result.available === false ? "taken" : "unavailable" });
        }
      } catch {
        if (!controller.signal.aborted) setUsernameCheck({ username: normalizedUsername, availability: "unavailable" });
      }
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [step, normalizedUsername, busy]);

  useEffect(() => {
    if (focusNextStep.current) {
      focusNextStep.current = false;
      steps.current?.querySelector<HTMLElement>('[aria-current="step"]')?.focus();
    }
  }, [step]);

  function goTo(next: Step) {
    focusNextStep.current = true;
    setStep(next);
  }

  function reloadOrganizations() {
    setService({ loading: true, available: false, message: "" });
    setRetry((value) => value + 1);
  }

  function changeMethod(review: boolean) {
    setPreferReview(review);
    setJoinKey("");
    setKeyError("");
    setError("");
  }

  function showOrganizationError(reason: RegistrationRequestError) {
    if (reason.code === "INVALID_ORGANIZATION_KEY") {
      setJoinKey("");
      setKeyError(reason.message);
      if (step === "organization") keyInput.current?.focus();
    } else {
      setError(reason.message);
      setJoinKey("");
      reloadOrganizations();
    }
    if (step !== "organization") goTo("organization");
  }

  async function verifyOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !service.available || (organizations.length > 0 && !selectedOrganization) || (byKey && !joinKey.trim())) return;
    onBusyChange(true);
    setError("");
    setKeyError("");
    try {
      const result = await sendRegistrationRequest<{ ok: boolean }>(registerCheckPath, { action: "organization", ...organization });
      if (result.ok !== true) throw new Error("暂时无法验证组织，请重试。");
      goTo("profile");
    } catch (reason) {
      if (reason instanceof RegistrationRequestError && (reason.code === "INVALID_ORGANIZATION_KEY" || refreshOrganizationCodes.includes(reason.code ?? ""))) {
        showOrganizationError(reason);
      } else {
        setError(reason instanceof Error ? reason.message : "无法验证组织，请重试。");
      }
    } finally {
      onBusyChange(false);
    }
  }

  async function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const focusField = (field: Field | undefined) => {
      if (field) form.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus();
    };
    setError("");
    const parsed = TeacherRegistrationSchema.safeParse({ username, ...profile, ...organization });
    if (!parsed.success) {
      const errors = parsed.error.flatten().fieldErrors;
      const invalid: Partial<Record<Field, string>> = {
        username: errors.username?.[0], displayName: errors.displayName?.[0], school: errors.school?.[0],
        contact: errors.contact?.[0], password: errors.password?.[0], confirmPassword: errors.confirmPassword?.[0],
      };
      setFieldErrors(invalid);
      focusField((Object.keys(invalid) as Field[]).find((field) => invalid[field]));
      if (errors.organizationId || errors.joinKey) {
        setError(errors.organizationId?.[0] || errors.joinKey?.[0] || "请重新确认组织。");
        goTo("organization");
      }
      return;
    }
    if (availability === "taken") {
      focusField("username");
      return;
    }
    onBusyChange(true);
    setFieldErrors({});
    try {
      const data = await sendRegistrationRequest<{ application: TeacherApplication }>(registerPath, parsed.data);
      if (!data.application) throw new Error("未收到注册结果，请到审核状态查询。");
      onRegistered(data.application, parsed.data.username);
    } catch (reason) {
      if (reason instanceof RegistrationRequestError) {
        if (reason.code === "USERNAME_TAKEN") {
          setFieldErrors({ username: reason.message });
          focusField("username");
          return;
        }
        if (reason.code === "INVALID_ORGANIZATION_KEY" || refreshOrganizationCodes.includes(reason.code ?? "")) {
          showOrganizationError(reason);
          return;
        }
      }
      setError(reason instanceof Error ? reason.message : "注册未完成，请重试。");
    } finally {
      onBusyChange(false);
    }
  }

  function profileField(name: Field) {
    return {
      name, value: name === "username" ? username : profile[name],
      error: fieldErrors[name] ?? (name === "username" && availability === "taken" ? takenUsernameMessage : undefined),
      readOnly: busy,
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const value = event.target.value;
        if (name === "username") onUsernameChange(value);
        else setProfile((current) => ({ ...current, [name]: value }));
        setFieldErrors((current) => ({ ...current, [name]: undefined, ...(name === "password" ? { confirmPassword: undefined } : {}) }));
        setError("");
      },
    };
  }

  return <>
    <ol ref={steps} aria-label="注册步骤" className={styles.steps}>
      <li tabIndex={-1} aria-current={step === "organization" ? "step" : undefined}>
        <span aria-hidden="true">{step === "profile" ? <Check size={15}/> : "1"}</span>选择组织
      </li>
      <li tabIndex={-1} aria-current={step === "profile" ? "step" : undefined}>
        <span aria-hidden="true">2</span>填写资料
      </li>
    </ol>
    {step === "organization" ? (
      <>
        {error && <p role="alert" className="pbl-auth-error">{error}</p>}
        {service.loading ? <p role="status" className={styles.stepNote}>正在加载组织…</p> : !service.available ? (
          <div className={styles.form}>
            <p role="alert" className="pbl-auth-error">{service.message}</p>
            <button className="pbl-auth-secondary" type="button" onClick={reloadOrganizations}>重新连接</button>
          </div>
        ) : (
          <form method="post" className={styles.form} onSubmit={verifyOrganization}>
            {organizations.length > 0 ? (
              <div className="pbl-auth-field">
                <label htmlFor={organizationFieldId} id={`${organizationFieldId}-label`}>加入组织</label>
                <Select.Root value={organizationId} required disabled={busy} onValueChange={(id) => {
                  setOrganizationId(id);
                  changeMethod(false);
                }}>
                  <Select.Trigger id={organizationFieldId} aria-labelledby={`${organizationFieldId}-label`} className={styles.selectTrigger}>
                    <Building2 size={18} className={styles.selectIcon} aria-hidden="true"/>
                    <span className={styles.selectValue}><Select.Value placeholder="请选择组织"/></span>
                    <Select.Icon asChild><ChevronDown size={18} className={styles.selectChevron} aria-hidden="true"/></Select.Icon>
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content className={styles.selectMenu} position="popper" sideOffset={6} collisionPadding={12}>
                      <Select.ScrollUpButton className={styles.selectScroll}><ChevronUp size={16} aria-hidden="true"/></Select.ScrollUpButton>
                      <Select.Viewport className={styles.selectOptions}>
                        {organizations.map(({ id, name }) => (
                          <Select.Item key={id} value={id} data-selected={id === organizationId} className={`pbl-choice ${styles.selectOption}`}>
                            <Select.ItemText>{name}</Select.ItemText>
                            <Select.ItemIndicator><Check size={16} aria-hidden="true"/></Select.ItemIndicator>
                          </Select.Item>
                        ))}
                      </Select.Viewport>
                      <Select.ScrollDownButton className={styles.selectScroll}><ChevronDown size={16} aria-hidden="true"/></Select.ScrollDownButton>
                    </Select.Content>
                  </Select.Portal>
                </Select.Root>
              </div>
            ) : <p className={styles.stepNote}>当前没有可加入的组织，注册申请将由管理员审核。</p>}
            {selectedOrganization?.acceptsJoinKey ? (
              <fieldset className={styles.methodGroup}>
                <legend>加入方式</legend>
                <div className={styles.methods}>
                  <label className={`pbl-choice ${styles.method}`} data-pbl-focus-surface>
                    <input type="radio" name="joinMethod" value="key" className="sr-only" checked={byKey} disabled={busy} onChange={() => changeMethod(false)}/>
                    <KeyRound size={17} aria-hidden="true"/>密钥验证
                  </label>
                  <label className={`pbl-choice ${styles.method}`} data-pbl-focus-surface>
                    <input type="radio" name="joinMethod" value="review" className="sr-only" checked={!byKey} disabled={busy} onChange={() => changeMethod(true)}/>
                    <ClipboardCheck size={17} aria-hidden="true"/>管理员审核
                  </label>
                </div>
              </fieldset>
            ) : selectedOrganization && <p className={styles.stepNote}>此组织由管理员审核，通过后即可登录。</p>}
            {byKey && <div className={styles.keyPanel}>
              <RegistrationField label="组织加入密钥" name="organizationJoinKey" secret
                hint="向组织管理员获取，区分大小写。" ref={keyInput} value={joinKey} error={keyError}
                autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
                readOnly={busy} onChange={(event) => { setJoinKey(event.target.value); setKeyError(""); setError(""); }}/>
            </div>}
            {selectedOrganization?.acceptsJoinKey && !byKey && <p className={styles.stepNote}>申请通过后即可登录教师端。</p>}
            <button className="pbl-auth-primary" type="submit"
              disabled={busy || (organizations.length > 0 && !selectedOrganization) || (byKey && !joinKey.trim())}>
              <span>{busy ? (byKey ? "正在验证密钥…" : "正在确认组织…") : "下一步"}</span><ArrowRight size={18} aria-hidden="true"/>
            </button>
          </form>
        )}
      </>
    ) : (
      <form method="post" className={styles.form} onSubmit={submitProfile} noValidate>
        <div className={styles.organizationSummary}>
          {selectedOrganization ? <>
            <Building2 size={18} aria-hidden="true"/>
            <strong>{selectedOrganization.name}</strong>
          </> : <ClipboardCheck size={18} aria-hidden="true"/>}
          <span>{byKey ? "密钥验证通过" : "管理员审核"}</span>
        </div>
        <div className={styles.fieldGrid}>
          <RegistrationField {...profileField("username")} label="登录账号" autoComplete="username"
            autoCapitalize="none" spellCheck={false} maxLength={64} hint={TEACHER_USERNAME_HINT}
            feedback={availability && availability !== "taken" ? usernameFeedback[availability] : undefined}
            confirmed={availability === "available"}/>
          <RegistrationField {...profileField("displayName")} label="真实姓名" autoComplete="name" maxLength={80}/>
          <RegistrationField {...profileField("school")} label="学校或单位" autoComplete="organization" maxLength={160}/>
          <RegistrationField {...profileField("contact")} label="联系方式" autoComplete="off" maxLength={160} hint="手机号或邮箱"/>
          <RegistrationField {...profileField("password")} label="登录密码" autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH} hint={PASSWORD_LENGTH_HINT} secret spellCheck={false}/>
          <RegistrationField {...profileField("confirmPassword")} label="确认密码" autoComplete="new-password"
            maxLength={PASSWORD_MAX_LENGTH} secret spellCheck={false}/>
        </div>
        {error && <p role="alert" className="pbl-auth-error">{error}</p>}
        <div className={styles.actions}>
          <button type="button" className="pbl-auth-secondary" disabled={busy} onClick={() => { setError(""); goTo("organization"); }}>
            <ArrowLeft size={16} aria-hidden="true"/>上一步
          </button>
          <button type="submit" className="pbl-auth-primary" disabled={busy}>
            <span>{busy ? "正在提交…" : byKey ? "注册并加入组织" : "提交注册申请"}</span><ArrowRight size={18} aria-hidden="true"/>
          </button>
        </div>
      </form>
    )}
  </>;
}
