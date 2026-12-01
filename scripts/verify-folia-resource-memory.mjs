import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const directory = path.join(root, '_third_party/folia-web/src/components/visualizer');
function load(name, inspect = '', dependencies = {}) {
    const source = readFileSync(path.join(directory, name), 'utf8') + inspect;
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    vm.runInNewContext(code, { exports, require: specifier => {
        if (specifier in dependencies) return dependencies[specifier];
        assert.equal(specifier, '../textMeasureCache');
        return load('textMeasureCache.ts');
    } });
    return exports;
}
const surfaces = load('diorama/dioramaParticleSurfaces.ts', '\nexport const cacheSize = () => surfaceCache.size;');
const first = surfaces.buildDioramaStructuredSurface('box', 80, 1);
assert.equal(surfaces.buildDioramaStructuredSurface('box', 80, 1), first, 'repeat frames reuse the existing typed arrays');
for (let index = 0; index < 400; index++) {
    surfaces.buildDioramaStructuredSurface('box', 80, 1 + index / 4);
    assert.ok(surfaces.cacheSize() <= 32, 'changing song layouts cannot retain every particle lattice');
}
const rebuilt = surfaces.buildDioramaStructuredSurface('box', 80, 1);
assert.notEqual(rebuilt, first, 'an old unused surface is evicted');
assert.deepEqual(Array.from(rebuilt.positions), Array.from(first.positions), 'eviction preserves regenerated rendering geometry');
console.log('Folia particle resource cache: 400 layouts bounded, reuse and regeneration passed.');

const { NebbiaGlyphCache } = load('nebbia/nebbiaGlyphs.ts', '', {
    '../../../services/lucideIconResolver': {},
    './nebbiaConstants': {},
    './nebbiaChars': { ICON_PREFIX: 'icon:' },
    './nebbiaSkeleton': {},
    './nebbiaStrokes': { getNebbiaStrokeMedians: () => [[[0, 0], [512, 1024], [1024, 0]]] },
});
const glyphs = new NebbiaGlyphCache('Arial', 400);
const originalGlyph = glyphs.get('\u4e00');
assert.equal(glyphs.get('\u4e00'), originalGlyph, 'Nebbia reuses a cached skeleton');
for (let index = 0; index < 1500; index++) {
    glyphs.get(String.fromCodePoint(0x4e00 + index));
    assert.ok(glyphs.cache.size <= 1024, 'successive songs cannot retain all previous glyph skeletons');
}
const rebuiltGlyph = glyphs.get('\u4e00');
assert.notEqual(rebuiltGlyph, originalGlyph, 'Nebbia drops old unused glyphs');
assert.equal(JSON.stringify(rebuiltGlyph), JSON.stringify(originalGlyph), 'eviction preserves stroke geometry and timing lengths');
glyphs.clear();
assert.equal(glyphs.cache.size, 0, 'song changes can release all previous glyph skeletons');

const { SentenceLayout } = load('../../utils/lyrics/sentenceLayout.ts');
SentenceLayout.splitByWesternWords('\u4e2d:hello world\u5c3e:');
assert.equal([...SentenceLayout.charCountCache.values()][0], 2);
SentenceLayout.splitByWesternWords('\u4e2d:hello world\u5c3e\u5c3e');
assert.equal([...SentenceLayout.charCountCache.values()][0], 1, 'same-length lines do not share separator counts');
for (let index = 0; index < 500; index++) {
    SentenceLayout.splitByWesternWords('\u4e2d:hello world' + '\u6587'.repeat(index));
    assert.ok(SentenceLayout.charCountCache.size <= 1, 'sentence counts are cleared before each line');
}
console.log('Folia Nebbia glyphs: 1500 skeletons bounded; sentence count isolation: 500 lines passed.');

const { PixiSceneCache } = load('pixiSceneCache.ts');
const liveScenes = new Set();
let builtScenes = 0, freedScenes = 0;
const scenes = new PixiSceneCache({
    count: () => 3,
    build: index => {
        const scene = { index, detached: false };
        liveScenes.add(scene);
        builtScenes++;
        return scene;
    },
    detach: scene => { scene.detached = true; },
    destroy: scene => {
        assert.ok(liveScenes.delete(scene), 'each retired scene is destroyed once');
        freedScenes++;
    },
});
for (let song = 0; song < 1500; song++) {
    const outgoingBatch = [...liveScenes].filter(scene => !scene.detached);
    scenes.retireAll();
    for (const previous of outgoingBatch) {
        assert.ok(liveScenes.has(previous), 'latest outgoing batch retains deferred disposal for smooth handover');
    }
    for (let index = 0; index < 3; index++) scenes.ensure(index);
    assert.ok(liveScenes.size <= 6, 'continuous handovers cannot starve cleanup and accumulate retired songs');
}
scenes.destroyAll();
assert.equal(liveScenes.size, 0);
assert.equal(freedScenes, builtScenes, 'closing the renderer frees active and deferred scenes');
console.log('Folia scene retirement: 1500 handovers bounded, latest transition retained, all scenes released.');

const { PromptPixiRuntime } = load('prompt/createPromptPixiRuntime.ts', '', {
    '../../../utils/fontStacks': {},
    '../pixi/loadPixi': {},
    '../pixi/pixiWebGLContext': {},
    '../pixi/pixiProgramLinks': {},
    '../wordColoring': load('wordColoring.ts'),
    './promptBox': { PROMPT_PALETTE: { bone: '#ffffff' } },
});
const sharedColor = { red: 1, green: 1, blue: 1, setValue() { return this; }, toNumber: () => 0xffffff };
const sharedTheme = { wordColors: [] };
const prompt = new PromptPixiRuntime({ Color: { shared: sharedColor } }, { song: { seed: 0, theme: sharedTheme, boxes: [] }, paused: false }, {});
prompt.stage = { alpha: 1 };
for (let song = 1; song <= 1500; song++) {
    prompt.swapSong({ seed: song, theme: sharedTheme, boxes: [] });
    assert.equal(prompt.highlightOf('song-' + song), null);
    assert.equal(prompt.highlightMap.size, 1, 'same-theme song changes release old token keys');
}
for (let token = 0; token < 1500; token++) {
    prompt.highlightOf('token-' + token);
    assert.ok(prompt.highlightMap.size <= 1024, 'a long song also has a bounded highlight working set');
}
sharedTheme.wordColors = [{ word: 'warm', color: '#ffffff' }];
assert.equal(prompt.highlightOf('warm'), 0xffffff, 'late keyword colors still invalidate cached misses');
console.log('Folia Prompt highlights: 1500 songs with one theme release old tokens; 1500-token cache bounded; late colors retained.');
