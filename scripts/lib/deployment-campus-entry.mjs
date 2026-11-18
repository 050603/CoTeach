import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { parse } from 'parse5';

export async function readDeploymentCampusEntry() {
  const file = path.join(homedir(), '.config/openpbl/site.env');
  const contents = await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const settings = parseEnv(contents);
  const value = settings.NEXT_PUBLIC_CAMPUS_ENTRY_URL?.trim();
  if (!value && settings.OPENPBL_DEPLOYMENT_ID?.trim() !== 'public') return null;

  const url = URL.parse(value ?? '');
  if (url?.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${file} 必须配置有效的 NEXT_PUBLIC_CAMPUS_ENTRY_URL（无凭据的 HTTPS 地址）。`);
  }
  return url.href;
}

function* elements(node, tagName) {
  if (node.tagName === tagName) yield node;
  for (const child of node.childNodes ?? []) yield* elements(child, tagName);
}

function textContent(node) {
  if (node.nodeName === '#text') return node.value;
  if (node.tagName === 'script' || node.tagName === 'style') return '';
  return (node.childNodes ?? []).map(textContent).join('');
}

export async function verifyDeploymentCampusEntry(buildDirectory, href) {
  const homepage = path.join(buildDirectory, 'server/app/index.html');
  const html = await readFile(homepage, 'utf8').catch(error => {
    if (error.code === 'ENOENT') throw new Error(`生产版本缺少首页 HTML：${homepage}`);
    throw error;
  });
  for (const main of elements(parse(html), 'main')) {
    for (const link of elements(main, 'a')) {
      if (link.attrs.some(attr => attr.name === 'href' && attr.value === href) &&
          textContent(link).includes('校园版入口')) return;
    }
  }
  throw new Error('生产版本首页缺少与站点配置一致的「校园版入口」链接。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const href = await readDeploymentCampusEntry();
    if (href) {
      await verifyDeploymentCampusEntry(process.argv[2], href);
      console.log('生产版本首页校园版入口校验通过。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
