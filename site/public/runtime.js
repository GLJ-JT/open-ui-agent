// Open UI Agent browser runtime (MVP Profile 0.3 shape).
// Loads the published manifest + network, exposes submit_for_review
// to the page and to peer agent sites. No key leaves this origin.
const BASE = new URL('.', import.meta.url).href;
export async function loadNetwork() {
  const manifest = await (await fetch(new URL('agent-manifest.json', BASE))).json();
  const net = manifest.networks[0];
  const network = await (await fetch(new URL(net.hocon, BASE))).json();
  return { manifest, network, front_man: net.front_man };
}
export async function submit_for_review(input = {}) {
  const res = await fetch(new URL('api/actions/submit_for_review', BASE), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('submit_for_review failed: ' + res.status);
  return res.json();
}
export async function get_standard() {
  return (await fetch(new URL('api/actions/get_standard', BASE))).json();
}
if (typeof window !== 'undefined') {
  window.OpenUIAgent = { loadNetwork, submit_for_review, get_standard };
}
