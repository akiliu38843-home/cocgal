// 一次性测试：用真实 LLM 生成修道院进场叙事 + 建议行动 + 模拟一次玩家行动后的叙事
// 跑法: npm run test:narration
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAICompatibleProvider } from '../src/llm/openai-compatible.js';
import { LlmAdapter } from '../src/llm/adapter.js';
import { buildSceneContext } from '../src/llm/prompts.js';
import { InMemoryNarrativeState } from '../src/engine/in-memory-narrative-state.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const baseUrl = process.env['LLM_BASE_URL'];
const apiKey = process.env['LLM_API_KEY'];
const model = process.env['LLM_MODEL'] ?? 'gpt-5.4-mini';
if (!baseUrl || !apiKey) { console.error('❌ 缺 LLM 配置'); process.exit(1); }

const j = JSON.parse(readFileSync(resolve(ROOT, 'src/scenarios/ideapotheosis.json'), 'utf-8'));
const sceneId = process.argv[2] ?? 'scene_monastery';
const scene = j.scenes.find((s: any) => s.id === sceneId);
if (!scene) { console.error('❌ 找不到 scene', sceneId); process.exit(1); }

const provider = new OpenAICompatibleProvider({ baseUrl: baseUrl!, apiKey: apiKey!, model, timeoutMs: 120_000 });
const adapter = new LlmAdapter({ provider });
const narrative = new InMemoryNarrativeState({ startSceneId: j.startSceneId });
const character = { name: '调查员', occupation: '记者', currentHp: 12, maxHp: 12, currentSanity: 60, maxSanity: 60, conditions: [] };

const ctxParams = {
  scenario: { id: j.id, title: j.title, setting: j.setting, styleGuide: j.styleGuide, authorNotes: j.authorNotes, npcs: j.npcs },
  scene: { id: scene.id, name: scene.name, description: scene.description, hints: scene.hints, expectedChecks: scene.expectedChecks },
  character,
  narrative,
};

const line = (s: string) => console.log(s);
const hr = (t: string) => { console.log('\n' + '═'.repeat(60)); console.log('  ' + t); console.log('═'.repeat(60)); };

(async () => {
  line(`模型: ${model} | 场景: ${scene.name} (${sceneId})`);

  hr('① 进场叙事 (enterScene)');
  const t0 = Date.now();
  const entry = await adapter.enterScene(ctxParams);
  line(`[type=${entry.type} | ${entry.text.length}字 | ${((Date.now()-t0)/1000).toFixed(1)}s]\n`);
  line(entry.text);

  hr('② AI 建议的行动 (suggestActions)');
  const sceneContext = buildSceneContext(ctxParams);
  const actions = await adapter.suggestActions({ sceneContext, count: 4 });
  line(`[共 ${actions.length} 个行动]`);
  actions.forEach((a: any, i: number) => {
    line(`\n[${i+1}] ${a.label}${a.check ? `  (检定: ${a.check.skill}/${a.check.difficulty})` : ''}${a.sanityCost ? '  ⚠SAN' : ''}`);
    if (a.check) {
      line(`    ✓成功: ${a.successNarrate}`);
      line(`    ✗失败: ${a.failNarrate}`);
    } else {
      line(`    → ${a.resultNarrate}`);
    }
  });

  const freeAction = process.argv[3] ?? '我环顾四周，仔细观察这个地方';
  hr(`③ 模拟玩家自由行动："${freeAction}"`);
  const t1 = Date.now();
  const act = await adapter.resolvePlayerAction(freeAction);
  line(`[type=${act.type} | ${act.text.length}字 | ${((Date.now()-t1)/1000).toFixed(1)}s]\n`);
  line(act.text);
  if ((act as any).skill) line(`\n(请求检定: ${(act as any).skill} / ${(act as any).difficulty})`);

  line('\n');
})().catch(e => { console.error('❌', e); process.exit(1); });
