// One subagent = one Claude tool-use loop with its own role, tools and step budget.
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = process.env.SWARM_MODEL || 'claude-sonnet-5-6';
export const MODELS = [...new Set([MODEL, 'claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'])];
export const mock = process.env.SWARM_MOCK === '1'; // tests only: scripted model, real browsers
export const live = !mock && !!process.env.ANTHROPIC_API_KEY;
const MAX_STEPS = Math.max(3, Number(process.env.AGENT_MAX_STEPS || 12));

const client = live ? new Anthropic() : null;

// Each step resends the conversation so far. Marking its end as cacheable means the repeat is
// read back at the cheaper cached rate instead of being paid for in full every time.
function cached(messages) {
  const last = messages[messages.length - 1];
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
  const marked = blocks.map((b, i) => (i === blocks.length - 1 ? { ...b, cache_control: { type: 'ephemeral' } } : b));
  return [...messages.slice(0, -1), { ...last, content: marked }];
}

// Anthropic's hosted web search, alongside the swarm's own browsers. Dropped automatically
// if the API rejects the tool version (set WEB_SEARCH_TOOL to change or "off" to disable).
let webSearchType = process.env.WEB_SEARCH_TOOL || 'web_search_20250305';
if (webSearchType === 'off') webSearchType = null;

export const FINISH_TOOL = {
  name: 'finish',
  description: 'End your work and hand your findings to the rest of the swarm. Call this exactly once, when done.',
  input_schema: {
    type: 'object',
    properties: {
      report: { type: 'string', description: 'Your findings in concise markdown. Facts with their source URLs. Say "not found" where you could not confirm something.' },
      repo: { type: 'string', description: 'Only if you identified the official source repository: "owner/name" on GitHub. Otherwise omit.' },
    },
    required: ['report'],
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Scripted stand-in for the model, used by the test run so the real pipeline, tools,
// browsers and dashboard can be exercised without an API key.
async function mockCreate({ system, tools, messages }, onDelta) {
  const turn = messages.filter((m) => m.role === 'assistant').length;
  const role = (/You are (\w+)/.exec(system) || [])[1] || '';
  const pages = (process.env.MOCK_URLS || '').split(',').filter(Boolean);
  const start = { Scout: 0, Hunter: 1, Mapper: 2 }[role] || 0;
  const has = (n) => tools.some((t) => t.name === n);
  const say = async (text) => {
    for (const w of text.split(/(?<= )/)) {
      onDelta(w);
      await sleep(28);
    }
    return { type: 'text', text };
  };
  const usage = { input_tokens: 1800 + turn * 2400, output_tokens: 160 + turn * 60 };
  const use = async (name, input, text) => ({
    usage,
    stop_reason: 'tool_use',
    content: [await say(text), { type: 'tool_use', id: `mock_${turn}_${name}`, name, input }],
  });
  await sleep(300);
  if (turn < 3 && has('browser_open') && pages.length) {
    return use('browser_open', { url: pages[(start + turn) % pages.length] }, `Scripted step ${turn + 1}. Opening the next page to read its headings, links and controls before deciding where to go.`);
  }
  if (role === 'Builder' && turn === 0) return use('brain_search', { query: 'test pattern' }, 'Scripted step. Looking for earlier finds to build on.');
  if (role === 'Builder' && turn === 1) return use('publish_build', { title: 'Scripted build', html: '<!doctype html><html><head><title>Scripted build</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4c20d;font:600 28px system-ui}button{font:inherit;padding:16px 28px}</style></head><body><main><h1>Scripted build</h1><button onclick="this.textContent=++n+\' bees\'">0 bees</button><script>let n=0</script></main></body></html>' }, 'Scripted step. Building the first working version as one page.');
  if (role === 'Learner' && turn < 4) return use('brain_save', { kind: ['style', 'interface', 'prompting', 'mechanics'][turn], title: `Scripted ${['style', 'interface', 'prompting', 'mechanics'][turn]} lesson`, content: 'A scripted note from the test model, standing in for a real lesson.' }, 'Scripted step. Turning this run into a lesson.');
  if (has('brain_save') && turn < 4) return use('brain_save', { kind: 'code', title: `${role} test pattern`, content: 'Scripted test note.', tags: ['test'] }, 'Scripted step. Saving a reusable pattern to the brain so a later run can start from it.');
  return use('finish', { report: '# Scripted headline about fee splits\n\n## Scripted test report\n\n- This run used the **test model**, not a real one.\n- The browser activity on the wall was real.' }, 'Scripted step. Enough gathered here, so writing up the findings and handing them to the rest of the swarm.');
}

export async function runAgent({ model = MODEL, system, prompt, tools, handlers, maxTokens = 4096, onLog, onDelta = () => {}, onUsage = () => {}, useWebSearch = false }) {
  if (!live && !mock) throw new Error('No model key: set ANTHROPIC_API_KEY');
  const messages = [{ role: 'user', content: prompt }];
  const defs = [...tools, FINISH_TOOL];
  let result = null;

  for (let step = 0; step < MAX_STEPS && !result; step++) {
    const lastStep = step === MAX_STEPS - 1;
    if (lastStep) {
      const tail = messages[messages.length - 1];
      const note = { type: 'text', text: 'Your step budget is used up. Call finish now with what you have.' };
      if (Array.isArray(tail.content)) tail.content.push(note);
    }
    const request = {
      model,
      max_tokens: maxTokens,
      system,
      messages,
      tools: useWebSearch && webSearchType && !lastStep ? [...defs, { type: webSearchType, name: 'web_search', max_uses: 4 }] : defs,
      ...(lastStep ? { tool_choice: { type: 'tool', name: 'finish' } } : {}),
    };

    let res;
    try {
      if (mock) res = await mockCreate(request, onDelta);
      else {
        const stream = client.messages.stream({ ...request, messages: cached(messages) });
        stream.on('text', onDelta);
        res = await stream.finalMessage();
      }
      onUsage(res.usage || {});
    } catch (e) {
      if (webSearchType && e.status === 400 && /web_search|tool/i.test(e.message || '')) {
        webSearchType = null; // this API version does not accept it; carry on with browsers only
        step--;
        continue;
      }
      throw e;
    }

    messages.push({ role: 'assistant', content: res.content });
    for (const b of res.content) {
      if (b.type === 'text' && b.text.trim()) onLog('think', b.text.trim());
      if (b.type === 'server_tool_use' && b.name === 'web_search') onLog('tool', `web search: ${(b.input && b.input.query) || ''}`);
    }

    const uses = res.content.filter((b) => b.type === 'tool_use');
    if (!uses.length) {
      if (res.stop_reason === 'pause_turn') continue;
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      result = { report: text || 'No findings returned.' };
      break;
    }

    const results = [];
    for (const u of uses) {
      if (u.name === 'finish') {
        result = { report: String((u.input && u.input.report) || ''), repo: u.input && u.input.repo };
        results.push({ type: 'tool_result', tool_use_id: u.id, content: 'ok' });
        continue;
      }
      const handler = handlers[u.name];
      let out;
      let isError = false;
      try {
        if (!handler) throw new Error(`Unknown tool ${u.name}`);
        onLog('tool', describe(u.name, u.input));
        out = await handler(u.input || {});
      } catch (e) {
        isError = true;
        out = `Error: ${e.message}`;
        onLog('error', `${u.name}: ${e.message}`);
      }
      const content = typeof out === 'string' ? out : JSON.stringify(out);
      results.push({ type: 'tool_result', tool_use_id: u.id, content: content.slice(0, 12_000), ...(isError ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }

  return result || { report: 'Ran out of steps before finishing.' };
}

function describe(name, input) {
  const v = input.url || input.query || input.repo || input.path || input.title || '';
  const extra = input.path && input.repo ? ` ${input.repo}/${input.path}` : ` ${v}`;
  return `${name.replace(/_/g, ' ')}${extra}`.trim().slice(0, 200);
}
