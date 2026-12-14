import { base64, encrypt, decrypt } from './vault.js';

const label = 'baidu-backup-v1';
const maxSize = 32 * 1024 * 1024;

function entry({time, question, answer, model, title, url, quote}) {
  if (!Number.isFinite(time) || typeof question !== 'string' || typeof answer !== 'string' ||
      [model,title,url,quote].some(v => v !== undefined && typeof v !== 'string')) throw Error('收藏内容格式不正确。');
  return {time, question, answer, model, title, url, quote};
}

export class EmptyLibraryError extends Error {}

export async function snapshot(vault) {
  const clips = (await vault.clips()).map(entry);
  if (!clips.length) throw new EmptyLibraryError('还没有收藏，未创建空备份。');
  const time = Date.now();
  const salt = base64(crypto.getRandomValues(new Uint8Array(16)));
  const key = await vault.cloudKey({salt});
  const box = await encrypt(key, label, {time, clips});
  const file = new Blob([JSON.stringify({format:label, salt, box})], {type:'application/json'});
  if (file.size > maxSize) throw Error('加密备份超过 32 MB，本次未上传。');
  const stamp = new Date(time).toISOString().replace(/[-:]/g,'').slice(0,15);
  return {file, name:`yez-${stamp}Z-${crypto.randomUUID()}.json`, count:clips.length, time};
}

export async function readSnapshot(vault, file) {
  if (file.size > maxSize) throw Error('请选择不超过 32 MB 的页摘备份。');
  try {
    const data = JSON.parse(await file.text());
    if (data?.format !== label) throw Error();
    const key = await vault.cloudKey(data);
    const saved = await decrypt(key, label, data.box);
    if (!Number.isFinite(saved?.time) || !Array.isArray(saved.clips) || !saved.clips.length) throw Error();
    return {time:saved.time, clips:saved.clips.map(entry)};
  } catch {
    throw Error('无法打开备份，请检查主密码是否与备份时一致、文件是否完整。');
  }
}

export function missingClips(saved, current) {
  const known = new Set(current.map(clip => JSON.stringify(entry(clip))));
  return saved.filter(clip => {
    const value = JSON.stringify(entry(clip));
    if (known.has(value)) return false;
    known.add(value);
    return true;
  });
}
