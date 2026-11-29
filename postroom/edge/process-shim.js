// Supabase Edge Functions refuse changes to the real environment, but Postroom loads its settings into process.env.
// Every `process` in the bundle is this one instead: the same process, with a private, writable copy of the environment.
import realProcess from 'node:process';
import { Buffer as RealBuffer } from 'node:buffer';
const env = { ...realProcess.env };
export const process = new Proxy(realProcess, {
  get: (t, k) => (k === 'env' ? env : typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
});
export const Buffer = RealBuffer;
