import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractSchema, diffSchemas, renderMarkdown } from '../../scripts/api-snapshot.mjs';

const sampleSubtree = (opts = {}) => ({
  '/Evil/API/Rigs': {
    meta: { properties: { loadedName: { type: 'string', readOnly: true } }, 'x-methods': { saveRig: { argumentsMeta: [], resultMeta: { type: 'boolean' } } } },
    value: {
      product: opts.product ?? 'HG12',
      hasVocals: !!opts.hasVocals,
      hasExtAmp: !!opts.hasExtAmp,
      hasAltOut: false, hasExternalStorage: false, hasSeperateOutput: false, hasSongView: false, is4Inch: !opts.hasVocals,
      loadedName: 'My Personal Rig Name',
    },
  },
  '/Evil/API/Blocks': {
    meta: { properties: {}, 'x-methods': {} },
    value: {
      ModuleTypes: ['Empty Slot', 'Anxiety OD', 'Anxiety OD 2', ...(opts.extraModels ?? [])],
      BlockSelectorCategories: ['Overdrive', ...(opts.hasVocals ? ['Vocal'] : []), 'Unreleased'],
    },
  },
  '/Evil/Engine/Patch/Chain': {
    meta: { properties: { Routing: { type: 'integer', minimum: 0, maximum: 4, 'x-options': { strings: opts.routings ?? ['S', 'SPS-1'] } } }, 'x-methods': {} },
    value: { Routing: 0 },
  },
  '/Evil/Engine/FootSwitch': {
    meta: {
      properties: Object.fromEntries(Array.from({ length: opts.fsCount ?? 6 }, (_, i) => [`FootSwitchOn${i + 1}`, { type: 'boolean' }])),
      'x-methods': { moveAssignment: { argumentsMeta: [{ type: 'integer' }, { type: 'integer' }], resultMeta: { type: 'boolean' } } },
    },
    value: {},
  },
  '/Evil/Engine/Patch/Neural_Amp_Modeler': {
    meta: { properties: { LoadedClone: { type: 'string', 'x-options': { fileType: 9, startPath: 'Neural Amp Modeler' } } }, 'x-methods': {} },
    value: { LoadedClone: 'Neural Amp Modeler/User/Secret.nam' },
  },
  ...(opts.extraObjects ?? {}),
});

describe('API schema snapshot, diff, and Markdown generator', () => {
  it('extracts a clean privacy-safe schema without personal rig or file names', () => {
    const schema = extractSchema(sampleSubtree(), { capturedAt: '2026-01-01T00:00:00Z' });
    const raw = JSON.stringify(schema);
    assert.equal(schema.format, 'headrush-api-schema/v1');
    assert.equal(schema.unit.modelName, 'HeadRush Flex Prime');
    assert.equal(schema.unit.footswitches, 6);
    assert.deepEqual(schema.models, ['Anxiety OD']);
    assert.equal(schema.fileBackedBlocks['Neural Amp Modeler'].fileProperties.LoadedClone.fileType, 9);
    assert.ok(!raw.includes('My Personal Rig Name'));
    assert.ok(!raw.includes('Secret.nam'));
  });

  it('detects added/removed paths, properties, methods, capabilities, and models in diffSchemas()', () => {
    const flex = extractSchema(sampleSubtree({ product: 'HG12', fsCount: 6 }));
    const core = extractSchema(sampleSubtree({
      product: 'HV01', fsCount: 10, hasVocals: true, hasExtAmp: true,
      routings: ['S', 'SPS-1', 'Vocal'],
      extraModels: ['Vocal Doubler'],
      extraObjects: { '/Evil/Engine/Mic': { meta: { properties: { On: { type: 'boolean' } }, 'x-methods': {} }, value: {} } },
    }));

    const identical = diffSchemas(flex, flex);
    assert.equal(identical.hasChanges, false);

    const d = diffSchemas(flex, core);
    assert.equal(d.hasChanges, true);
    assert.deepEqual(d.pathsAdded, ['/Evil/Engine/Mic']);
    assert.deepEqual(d.modelsAdded, ['Vocal Doubler']);
    assert.ok(d.unitChanges.some((c) => c.field === 'footswitches' && c.from === 6 && c.to === 10));
    assert.ok(d.objectChanges['/Evil/Engine/FootSwitch'].propsAdded.includes('FootSwitchOn10'));
  });

  it('renders readable Markdown reference comparing multiple models', () => {
    const flex = extractSchema(sampleSubtree({ product: 'HG12', fsCount: 6 }));
    const core = extractSchema(sampleSubtree({
      product: 'HV01', fsCount: 10, hasVocals: true,
      extraObjects: { '/Evil/Engine/Mic': { meta: { properties: { On: { type: 'boolean' } }, 'x-methods': {} }, value: {} } },
    }));
    const md = renderMarkdown([flex, core]);
    assert.ok(md.includes('HeadRush Flex Prime (`HG12`)'));
    assert.ok(md.includes('HeadRush Core (`HV01`)'));
    assert.ok(md.includes('### `/Evil/Engine/Mic`'));
    assert.ok(md.includes('HeadRush Core only'));
    assert.ok(md.includes('`FootSwitchOn<n> (10×)`'));
    assert.ok(md.includes('Handling Firmware Updates'));
  });
});
