import { describe, expect, it } from 'vitest';
import { expandTeachingAnimationActionGroups, expandTeachingAnimationEvents, expandTeachingAnimationSubtreeHides,
  expandTeachingAnimationTransientStates } from './authoring-expansion';
import { teachingAnimationSampleProgresses } from './frame';
import { sampleTeachingAnimationNodeStates } from './html-scene';
import { animationManuscriptFingerprint, auditTeachingAnimationResource, parseTeachingAnimationResource } from './resource';
import { auditTeachingAnimationVisualDesign, parseTeachingAnimationVisualDesign } from './visual-design';
import { expandTeachingAnimationStateChanges } from '../generation/manuscript-teaching-animations';

const narration = [{ id: 's', text: '先写条件。两边同除。得到结果。返回课件。' }];
// Same controlled text, actual SVG strokes and immutable anchors exercised by
// html-scene.test.ts. The shorthand must leave that executable contract intact.
const resource = (actions: unknown[] = []) => ({ kind: 'teaching-animation', version: 2, id: 'html-equation',
  title: '等式变化', question: '为什么两边要同时除？', rationale: '显示同一个操作',
  visualIdea: '条件保留，当前等式逐步替换', sourceBasis: ['两边同除非零数，等式成立'],
  manuscriptFingerprint: animationManuscriptFingerprint(narration), width: 1280, height: 720, actionPolicy: 'authored-v1',
  scene: { html: '<section><p data-node="source">除数2不为零</p><p data-node="token">两边同除2</p><p data-node="later">得到结果</p><svg data-node="art" viewBox="0 0 200 100"><path data-node="line" d="M0 0H100" stroke="#123456" fill="none"/><path data-node="line2" d="M0 40H100" stroke="#123456" fill="none"/></svg></section>',
    css: 'section{display:grid;gap:24px}p{font-size:32px}' },
  beats: [{ id: 'given', speechId: 's', speechAnchor: { quote: '先写条件' }, goal: '建立条件', explanation: '除数不为零',
    durationMs: 1500, states: ['source', 'token', 'art', 'line', 'line2'].map((nodeId) => ({ nodeId })), actions },
  { id: 'divide', speechId: 's', speechAnchor: { quote: '两边同除' }, goal: '同除', explanation: '两边同除2保持相等',
    durationMs: 1500, states: ['source', 'token', 'later', 'art', 'line', 'line2'].map((nodeId) => ({ nodeId })), actions: [] as unknown[] }],
  exit: { speechId: 's', speechAnchor: { quote: '返回课件' } } });
const action = (effect = 'pop') => ({ effect, reason: '识别当前讲授对象', at: 0, durationMs: effect === 'appear' ? 0 : 300 });

describe('single-record authoring events', () => {
  const explicitResource = () => ({ ...resource([{ ...action('highlight'), nodeId: 'token', at: 0.2 }]),
    visualDesign: { version: 'visual-evidence-v1', objective: '保留非零条件，再观察两边的同一操作',
      subjects: [{ id: 'condition', label: '非零条件', kind: 'text', nodeIds: ['source'], sourceQuote: '两边同除非零数，等式成立' },
        { id: 'operation', label: '两边同除', kind: 'text', nodeIds: ['token'], sourceQuote: '两边同除非零数，等式成立' }],
      moments: [{ beatId: 'given', subjectIds: ['condition'], observe: '除数2不为零', infer: '可以选择非零除数2' },
        { beatId: 'divide', subjectIds: ['condition', 'operation'], observe: '条件和两边同除2同时保留', infer: '两边同除非零数，等式成立' }],
      pptComplements: [] },
  });
  const eventResource = () => {
    const explicit = explicitResource();
    const { beats, ...rest } = explicit;
    return { ...rest, visualDesign: { ...explicit.visualDesign, moments: [] as unknown[] },
      events: beats.map((beat, index) => {
        const { beatId: _beatId, ...evidence } = explicit.visualDesign.moments[index];
        return { ...beat, evidence };
      }),
    };
  };

  it('projects every event exactly once into the same executable beats and visual moments without mutation', () => {
    const input = eventResource(), before = structuredClone(input);
    const expanded = expandTeachingAnimationEvents(input), expected = explicitResource();
    expect(expanded).toEqual(expected);
    expect(Object.hasOwn(expanded, 'events')).toBe(false);
    expect(input).toEqual(before);
    expect(expanded.scene).toBe(input.scene);
    const actual = parseTeachingAnimationResource(expanded, narration)!;
    const reference = parseTeachingAnimationResource(expected, narration)!;
    expect(actual).toBeDefined(); expect(actual).toEqual(reference);
    expect(parseTeachingAnimationVisualDesign(expanded.visualDesign)).toEqual(parseTeachingAnimationVisualDesign(expected.visualDesign));
    expect(auditTeachingAnimationResource(actual)).toEqual(auditTeachingAnimationResource(reference));
    expect(auditTeachingAnimationVisualDesign(actual)).toEqual([]);
    for (const eventDurationMs of [1500, 10000]) for (const [beatIndex, beat] of actual.beats.entries()) {
      const samples = teachingAnimationSampleProgresses(beat, eventDurationMs);
      for (const progress of [...samples, ...samples.toReversed()])
        expect(sampleTeachingAnimationNodeStates(actual, beatIndex, progress, eventDurationMs))
          .toEqual(sampleTeachingAnimationNodeStates(reference, beatIndex, progress, eventDurationMs));
    }
  });

  it('accepts an omitted moments projection and preserves exact text, timing, actions, state and unrelated fields', () => {
    const input = eventResource();
    Reflect.deleteProperty(input.visualDesign, 'moments');
    Object.assign(input, { authorMetadata: { enabled: false, count: 0 } });
    Object.assign(input.visualDesign, { futureDesignField: { enabled: false } });
    Object.assign(input.visualDesign.subjects[0], { futureSubjectField: 0 });
    Object.assign(input.events[0], { anchorId: 'saved-anchor', endSpeechAnchor: { quote: '两边同除' },
      keyframes: [{ at: 0, states: [{ nodeId: 'source', visible: false }] }],
      stateChanges: { show: ['source'], hide: [] }, futureEventField: { enabled: false, offset: 0 } });
    input.events[0].evidence.observe = '  除数2不为零\n';
    input.events[0].evidence.infer = '\n可以选择非零除数2  ';
    const before = structuredClone(input), expanded = expandTeachingAnimationEvents(input);
    const beats = expanded.beats as Record<string, unknown>[];
    const design = expanded.visualDesign as Record<string, unknown>;
    const moments = design.moments as Record<string, unknown>[];
    const expectedBeat: Record<string, unknown> = { ...input.events[0] }; delete expectedBeat.evidence;
    expect(beats[0]).toEqual(expectedBeat);
    expect(beats[0].actions).toBe(input.events[0].actions);
    expect(beats[0].states).toBe(input.events[0].states);
    expect(beats[0].keyframes).toEqual([{ at: 0, states: [{ nodeId: 'source', visible: false }] }]);
    expect(moments[0]).toEqual({ beatId: 'given', subjectIds: ['condition'],
      observe: '  除数2不为零\n', infer: '\n可以选择非零除数2  ' });
    expect(expanded.authorMetadata).toEqual({ enabled: false, count: 0 });
    expect(design.futureDesignField).toEqual({ enabled: false });
    expect(design.subjects).toBe(input.visualDesign.subjects);
    expect(input).toEqual(before);
  });

  it('keeps every loop event in author order rather than sorting, merging or inferring execution', () => {
    const input = eventResource();
    const ids = ['guard-1', 'read-1', 'branch-1', 'update-1', 'increment-1', 'return-1',
      'guard-2', 'read-2', 'branch-2', 'update-2', 'increment-2', 'return-2', 'guard-exit', 'exit'];
    input.events = ids.map((id, index) => ({ ...input.events[0], id,
      goal: `事件${index}`, explanation: `严格保留作者的第${index}项讲解`,
      evidence: { subjectIds: ['operation', 'condition'], observe: `第${index}项实际观察`, infer: `第${index}项原有推理` } }));
    const before = structuredClone(input), expanded = expandTeachingAnimationEvents(input);
    expect((expanded.beats as Record<string, unknown>[]).map(({ id }) => id)).toEqual(ids);
    const moments = (expanded.visualDesign as Record<string, unknown>).moments as Record<string, unknown>[];
    expect(moments.map(({ beatId }) => beatId)).toEqual(ids);
    expect(moments.every(({ subjectIds }) => JSON.stringify(subjectIds) === JSON.stringify(['operation', 'condition']))).toBe(true);
    for (const [index, event] of input.events.entries()) {
      const beat = { ...event }; Reflect.deleteProperty(beat, 'evidence');
      expect((expanded.beats as unknown[])[index]).toEqual(beat);
      expect(moments[index]).toEqual({ beatId: event.id, ...event.evidence });
    }
    expect(input).toEqual(before);
  });

  it.each(['goal', 'explanation', 'both'])('copies only omitted %s from the exact event evidence, preserving the executable resource', (omitted) => {
    const input = eventResource(), expected = explicitResource();
    for (const [index, event] of input.events.entries()) {
      if (omitted !== 'explanation') { Reflect.deleteProperty(event, 'goal'); expected.beats[index].goal = event.evidence.observe; }
      if (omitted !== 'goal') { Reflect.deleteProperty(event, 'explanation'); expected.beats[index].explanation = event.evidence.infer; }
    }
    const before = structuredClone(input), expanded = expandTeachingAnimationEvents(input);
    expect(expanded).toEqual(expected); expect(input).toEqual(before);
    const actual = parseTeachingAnimationResource(expanded, narration), reference = parseTeachingAnimationResource(expected, narration);
    expect(actual).toBeDefined(); expect(actual).toEqual(reference);
  });

  it.each([undefined, null, '', ' ', false, 0, [], {}])('never replaces explicitly invalid labels with healthy evidence text: %j', (invalid) => {
    for (const key of ['goal', 'explanation']) {
      const input = eventResource(); Object.assign(input.events[0], { [key]: invalid });
      const before = structuredClone(input), expanded = expandTeachingAnimationEvents(input);
      expect((expanded.beats as Record<string, unknown>[])[0][key]).toBe(invalid);
      expect(parseTeachingAnimationResource(expanded, narration)).toBeUndefined();
      expect(input).toEqual(before);
    }
  });

  it('enforces the existing 500-character goal limit when choosing the observation as its omitted label', () => {
    const input = eventResource(); Reflect.deleteProperty(input.events[0], 'goal');
    input.events[0].evidence.observe = '观'.repeat(500);
    const expanded = expandTeachingAnimationEvents(input);
    expect((expanded.beats as Record<string, unknown>[])[0].goal).toBe('观'.repeat(500));
    expect(parseTeachingAnimationResource(expanded, narration)).toBeDefined();
    input.events[0].evidence.observe += '察';
    expect(expandTeachingAnimationEvents(input)).toBe(input);
    // A separately authored short goal remains legal with a longer observation.
    input.events[0].goal = '明确的当前观察';
    expect(parseTeachingAnimationResource(expandTeachingAnimationEvents(input), narration)).toBeDefined();
  });

  it.each([undefined, null, false, {}, 'events', [], Array(1), [null], [false], [0], [[]]])
    ('retains the complete original object for a malformed or empty events collection: %j', (events) => {
      const input = eventResource(); Object.assign(input, { events });
      const before = structuredClone(input);
      expect(expandTeachingAnimationEvents(input)).toBe(input);
      expect(input).toEqual(before); expect(Object.hasOwn(input, 'events')).toBe(true);
    });

  it.each([[], undefined, null, false, resource().beats])('rejects any existing beats field, including an empty placeholder: %j', (beats) => {
    const input = eventResource(); Object.assign(input, { beats });
    expect(expandTeachingAnimationEvents(input)).toBe(input);
  });

  it.each([undefined, null, false, {}, [null], explicitResource().visualDesign.moments])
    ('rejects an existing nonempty or malformed moments field without overwriting it: %j', (moments) => {
      const input = eventResource(); Object.assign(input.visualDesign, { moments });
      expect(expandTeachingAnimationEvents(input)).toBe(input);
    });

  it.each([{ id: '' }, { id: ' ' }, { id: false }, { id: 0 }, { id: 'given' }, { id: 'e'.repeat(201) },
    { evidence: null }, { evidence: false }, { evidence: [] }, { evidence: {} },
    ...['subjectIds', 'observe', 'infer'].map((key) => ({ evidence: { subjectIds: ['condition'], observe: '实际观察', infer: '原有推理', [key]: undefined } })),
    ...[[], ['missing'], ['condition', 'condition'], [false], [0], [''], [' condition '], Array(1), 'condition', null]
      .map((subjectIds) => ({ evidence: { subjectIds, observe: '实际观察', infer: '原有推理' } })),
    ...['', ' ', false, 0, null, [], 'x'.repeat(3001)].flatMap((text) => [
      { evidence: { subjectIds: ['condition'], observe: text, infer: '原有推理' } },
      { evidence: { subjectIds: ['condition'], observe: '实际观察', infer: text } },
    ]),
  ])('does not partially project earlier valid events when a later event is invalid: %j', (change) => {
    const input = eventResource(); Object.assign(input.events[1], change);
    const before = structuredClone(input);
    expect(expandTeachingAnimationEvents(input)).toBe(input);
    expect(input).toEqual(before); expect(Object.hasOwn(input, 'beats')).toBe(false);
  });

  it.each([{ beatId: 'conflicting-beat' }, { extraEvidence: false }, { offset: 0 }])
    ('preserves unknown evidence fields by rejecting the whole projection instead of silently dropping them: %j', (extra) => {
      const input = eventResource(); Object.assign(input.events[1].evidence, extra);
      const before = structuredClone(input);
      expect(expandTeachingAnimationEvents(input)).toBe(input); expect(input).toEqual(before);
    });

  it.each([null, undefined, false, [], {}, { subjects: [] }, { subjects: Array(1) },
    { subjects: [null] }, { subjects: [{ id: false }] }, { subjects: [{ id: '' }] },
    { subjects: [{ id: 'condition' }, { id: 'condition' }] }, { subjects: [{ id: 'x'.repeat(101) }] },
  ])('requires an unambiguous existing visual-subject identity catalog: %j', (visualDesign) => {
    const input = eventResource(); Object.assign(input, { visualDesign });
    expect(expandTeachingAnimationEvents(input)).toBe(input);
  });

  it('matches the current visual-design parser at its real event, subject and text limits', () => {
    const input = eventResource();
    input.visualDesign.subjects = Array.from({ length: 80 }, (_, index) => ({ ...input.visualDesign.subjects[0],
      id: index === 0 ? 's'.repeat(100) : `subject-${index}` }));
    input.events = Array.from({ length: 40 }, (_, index) => ({ ...input.events[0], id: index === 0 ? 'e'.repeat(200) : `event-${index}`,
      evidence: { subjectIds: input.visualDesign.subjects.map(({ id }) => id), observe: 'o'.repeat(3000), infer: 'i'.repeat(3000) } }));
    const expanded = expandTeachingAnimationEvents(input);
    expect(expanded).not.toBe(input);
    expect(expanded.beats).toHaveLength(40);
    expect(parseTeachingAnimationVisualDesign(expanded.visualDesign)?.moments).toHaveLength(40);
    input.events.push({ ...input.events[0], id: 'overflow-event' });
    expect(expandTeachingAnimationEvents(input)).toBe(input);
    input.events.pop(); input.visualDesign.subjects.push({ ...input.visualDesign.subjects[0], id: 'overflow-subject' });
    expect(expandTeachingAnimationEvents(input)).toBe(input);
  });

  it('preserves invalid beat/action/state semantics for the existing executable validators', () => {
    const invalidAction = eventResource();
    invalidAction.events[0].actions = [{ ...action('draw'), nodeId: 'source' }];
    const actionOutput = expandTeachingAnimationEvents(invalidAction);
    expect(actionOutput).not.toBe(invalidAction);
    expect(parseTeachingAnimationResource(actionOutput, narration)).toBeUndefined();
    const invalidChanges = eventResource();
    Object.assign(invalidChanges.events[0], { states: undefined, stateChanges: { show: ['missing'] } });
    const stateOutput = expandTeachingAnimationEvents(invalidChanges);
    expect(expandTeachingAnimationStateChanges(stateOutput).issues.length).toBeGreaterThan(0);
    const invalidDesign = eventResource();
    invalidDesign.visualDesign.subjects[0].kind = 'code';
    const parsed = parseTeachingAnimationResource(expandTeachingAnimationEvents(invalidDesign), narration)!;
    expect(parsed).toBeDefined(); expect(auditTeachingAnimationVisualDesign(parsed).join()).toContain('实际代码对象');
  });

  it('leaves old resources without an events field exactly unchanged', () => {
    for (const input of [{}, resource(), explicitResource(), { beats: null, visualDesign: false }])
      expect(expandTeachingAnimationEvents(input)).toBe(input);
  });
});

describe('explicit current-event transient visibility', () => {
  type TransientBeat = ReturnType<typeof resource>['beats'][number] & {
    transientStates: string[];
    keyframes?: { at: number; states: { nodeId: string }[] }[];
  };
  type TransientResource = Omit<ReturnType<typeof resource>, 'beats'> & {
    transientNodeIds: string[];
    beats: TransientBeat[];
  };
  const transientResource = (): TransientResource => {
    const base = resource();
    const persistent = base.beats[0].states.filter(({ nodeId }) => nodeId !== 'token');
    return { ...base, transientNodeIds: ['token', 'later'], beats: [
      { ...base.beats[0], states: structuredClone(persistent), transientStates: ['token'],
        actions: [{ ...action('pop'), nodeId: 'token', at: 0.2 }] },
      { ...base.beats[1], states: structuredClone(persistent), transientStates: ['later'],
        keyframes: [{ at: 0, states: [...structuredClone(persistent), { nodeId: 'token' }] },
          { at: 0.5, states: [...structuredClone(persistent), { nodeId: 'later' }] }],
        actions: [{ ...action('highlight'), nodeId: 'later', at: 0.7 }] },
      { ...base.beats[1], id: 'finish', speechAnchor: { quote: '得到结果' }, states: structuredClone(persistent),
        transientStates: [] as string[], actions: [] as unknown[] },
    ] };
  };
  const explicitResource = (input = transientResource()) => {
    const { transientNodeIds: _transientNodeIds, ...rest } = input;
    return { ...rest, beats: input.beats.map(({ transientStates, ...beat }) => ({ ...beat,
      states: [...beat.states, ...transientStates.map((nodeId) => ({ nodeId }))] })) };
  };

  it('matches hand-authored complete states, keyframes, actions and every forward/reverse player sample exactly', () => {
    const input = transientResource(), before = structuredClone(input);
    const result = expandTeachingAnimationTransientStates(input), expected = explicitResource(input);
    expect(result.issues).toEqual([]); expect(result.resource).toEqual(expected); expect(input).toEqual(before);
    const actual = parseTeachingAnimationResource(result.resource, narration)!, reference = parseTeachingAnimationResource(expected, narration)!;
    expect(actual).toBeDefined(); expect(actual).toEqual(reference);
    expect(auditTeachingAnimationResource(actual)).toEqual(auditTeachingAnimationResource(reference));
    expect(actual.beats[0].states?.map(({ nodeId }) => nodeId)).toEqual(['source', 'art', 'line', 'line2', 'token']);
    expect(actual.beats[1].states?.map(({ nodeId }) => nodeId)).toEqual(['source', 'art', 'line', 'line2', 'later']);
    expect(actual.beats[2].states?.map(({ nodeId }) => nodeId)).toEqual(['source', 'art', 'line', 'line2']);
    for (const eventDurationMs of [1500, 10000]) for (const [index, beat] of actual.beats.entries()) {
      const samples = teachingAnimationSampleProgresses(beat, eventDurationMs);
      expect(samples).toEqual(teachingAnimationSampleProgresses(reference.beats[index], eventDurationMs));
      for (const progress of [...samples, ...samples.toReversed()])
        expect(sampleTeachingAnimationNodeStates(actual, index, progress, eventDurationMs))
          .toEqual(sampleTeachingAnimationNodeStates(reference, index, progress, eventDurationMs));
    }
    // A complete same-event keyframe may explicitly retain an earlier transient
    // object; this does not leak it into the next event's complete baseline.
    expect(sampleTeachingAnimationNodeStates(actual, 1, 0).has('token')).toBe(true);
    expect(sampleTeachingAnimationNodeStates(actual, 1, 1).has('token')).toBe(false);
    expect(sampleTeachingAnimationNodeStates(actual, 2, 0).has('later')).toBe(false);
  });

  it('runs after persistent stateChanges and never adds a transient object to that inherited baseline', () => {
    const input = transientResource();
    const delta = { ...input, beats: input.beats.map(({ states: _states, ...beat }, index) => ({ ...beat,
      stateChanges: { show: index ? [] : ['source', 'art', 'line', 'line2'], hide: [] } })) };
    expect(expandTeachingAnimationTransientStates(delta).resource).toBe(delta);
    expect(expandTeachingAnimationTransientStates(delta).issues.join()).toContain('完整持久states');
    const persistent = expandTeachingAnimationStateChanges(delta);
    expect(persistent.issues).toEqual([]);
    const result = expandTeachingAnimationTransientStates(persistent.resource);
    expect(result.issues).toEqual([]); expect(result.resource).toEqual(explicitResource(input));
    expect(input.beats.every(beat => beat.states.every(({ nodeId }) => !input.transientNodeIds.includes(nodeId)))).toBe(true);
  });

  it('preserves unrelated fields, exact parameter values and complete keyframe objects without sanitizing them', () => {
    const input = transientResource();
    Object.assign(input, { futureResourceField: { enabled: false, count: 0 } });
    Object.assign(input.beats[1], { futureBeatField: false });
    Object.assign(input.beats[1].states[0], { futureStateField: 0 });
    const before = structuredClone(input), result = expandTeachingAnimationTransientStates(input);
    const expanded = result.resource as typeof input & { futureResourceField: unknown };
    expect(result.issues).toEqual([]); expect(input).toEqual(before);
    expect(expanded.futureResourceField).toEqual({ enabled: false, count: 0 });
    expect(expanded.beats[1]).toMatchObject({ futureBeatField: false });
    expect(expanded.beats[1].states[0]).toEqual({ nodeId: 'source', futureStateField: 0 });
    expect(expanded.beats[1].keyframes).toBe(input.beats[1].keyframes);
    expect(expanded.beats[1].actions).toBe(input.beats[1].actions);
    expect(expanded.beats[1].states[0]).toBe(input.beats[1].states[0]);
    expect(parseTeachingAnimationResource(expanded, narration)).toBeUndefined();
  });

  it.each([undefined, null, false, 'token', {}, [''], [' token '], ['missing'], ['token', 'token'],
    [null], [false], [0], [[]], Array(1), Array.from({ length: 161 }, () => 'token')])
    ('rejects an invalid transient catalog without changing any event: %j', (transientNodeIds) => {
      const input = transientResource(); Object.assign(input, { transientNodeIds });
      const before = structuredClone(input), result = expandTeachingAnimationTransientStates(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0); expect(input).toEqual(before);
    });

  it.each([undefined, null, false, 'later', {}, [''], [' later '], ['missing'], ['source'], ['later', 'later'],
    [null], [false], [0], [[]], Array(1), Array.from({ length: 161 }, () => 'later')])
    ('keeps the entire original when a later event has invalid current visibility: %j', (transientStates) => {
      const input = transientResource(); Object.assign(input.beats[1], { transientStates });
      const before = structuredClone(input), result = expandTeachingAnimationTransientStates(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0); expect(input).toEqual(before);
      expect(Object.hasOwn(input.beats[0], 'transientStates')).toBe(true);
    });

  it('requires every event to declare its complete transient set and rejects undeclared or misplaced sets', () => {
    const missing = transientResource(); Reflect.deleteProperty(missing.beats[2], 'transientStates');
    expect(expandTeachingAnimationTransientStates(missing).resource).toBe(missing);
    expect(expandTeachingAnimationTransientStates(missing).issues.join()).toContain('必须显式');
    const undeclared = transientResource(); Reflect.deleteProperty(undeclared, 'transientNodeIds');
    expect(expandTeachingAnimationTransientStates(undeclared).resource).toBe(undeclared);
    expect(expandTeachingAnimationTransientStates(undeclared).issues.join()).toContain('未声明');
    const misplaced = { ...resource(), transientStates: [] };
    expect(expandTeachingAnimationTransientStates(misplaced).resource).toBe(misplaced);
    expect(expandTeachingAnimationTransientStates(misplaced).issues.join()).toContain('资源级状态');
  });

  it.each([undefined, null, false, {}, 'source', [null], [false], [{}], [{ nodeId: 0 }], [{ nodeId: 'missing' }],
    [{ nodeId: 'source' }, { nodeId: 'source' }], [{ nodeId: 'token' }], [{ nodeId: 'token', visible: false }], Array(1),
    Array.from({ length: 161 }, () => ({ nodeId: 'source' }))])
    ('rejects malformed, duplicate or doubly controlled persistent states: %j', (states) => {
      const input = transientResource(); Object.assign(input.beats[1], { states });
      const before = structuredClone(input), result = expandTeachingAnimationTransientStates(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0); expect(input).toEqual(before);
    });

  it('requires a real executable node catalog and bounded complete beats', () => {
    const malformed = transientResource(); malformed.scene.html += '<script>unsafe</script>';
    expect(expandTeachingAnimationTransientStates(malformed).resource).toBe(malformed);
    expect(expandTeachingAnimationTransientStates(malformed).issues.join()).toContain('真实data-node');
    for (const beats of [undefined, null, false, {}, [], [transientResource().beats[0], null], Array(1),
      Array.from({ length: 41 }, (_, index) => ({ ...transientResource().beats[0], id: `event-${index}` }))]) {
      const input = transientResource(); Object.assign(input, { beats });
      const result = expandTeachingAnimationTransientStates(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it('allows exact compound-node control without adding ancestors or cascading through descendants', () => {
    const input = transientResource();
    input.scene.html = input.scene.html.replace('<p data-node="token">两边同除2</p>', '<div data-node="phase"><p data-node="token">两边同除2</p></div>');
    input.transientNodeIds.push('phase'); input.beats[0].transientStates = ['phase', 'token'];
    const result = expandTeachingAnimationTransientStates(input);
    expect(result.issues).toEqual([]); expect(parseTeachingAnimationResource(result.resource, narration)).toBeDefined();
    input.beats[0].transientStates = ['token'];
    const missingParent = expandTeachingAnimationTransientStates(input);
    expect(missingParent.issues).toEqual([]);
    expect((missingParent.resource as typeof input).beats[0].states.some(({ nodeId }) => nodeId === 'phase')).toBe(false);
    expect(parseTeachingAnimationResource(missingParent.resource, narration)).toBeUndefined();
  });

  it('does not excuse hidden targets, invalid keyframes or non-SVG drawing after projection', () => {
    const hidden = transientResource(); hidden.beats[0].transientStates = [];
    expect(parseTeachingAnimationResource(expandTeachingAnimationTransientStates(hidden).resource, narration)).toBeUndefined();
    const badDraw = transientResource(); badDraw.beats[0].actions = [{ ...action('draw'), nodeId: 'token' }];
    expect(parseTeachingAnimationResource(expandTeachingAnimationTransientStates(badDraw).resource, narration)).toBeUndefined();
    const badFrame = transientResource(); badFrame.beats[1].keyframes![0].at = 0.1;
    const projected = expandTeachingAnimationTransientStates(badFrame);
    expect(projected.issues).toEqual([]);
    expect((projected.resource as typeof badFrame).beats[1].keyframes).toBe(badFrame.beats[1].keyframes);
    expect(parseTeachingAnimationResource(projected.resource, narration)).toBeUndefined();
  });

  it('uses the existing 160-state executable limit and accepts explicit empty catalogs as a no-op projection', () => {
    const input = transientResource();
    input.scene.html = '<section>' + Array.from({ length: 160 }, (_, index) => `<p data-node="n${index}">对象${index}</p>`).join('') + '</section>';
    input.transientNodeIds = Array.from({ length: 80 }, (_, index) => `n${index + 80}`);
    input.beats = input.beats.map(beat => ({ ...beat, keyframes: undefined, actions: [],
      states: Array.from({ length: 80 }, (_, index) => ({ nodeId: `n${index}` })), transientStates: [...input.transientNodeIds] }));
    const result = expandTeachingAnimationTransientStates(input);
    expect(result.issues).toEqual([]);
    expect((result.resource as typeof input).beats.every(beat => beat.states.length === 160)).toBe(true);
    expect(parseTeachingAnimationResource(result.resource, narration)).toBeDefined();
    const empty = { ...resource(), transientNodeIds: [], beats: resource().beats.map(beat => ({ ...beat, transientStates: [] })) };
    expect(expandTeachingAnimationTransientStates(empty)).toEqual({ resource: resource(), issues: [] });
  });

  it('does not postpone an author-declared early result, infer causal order or clear any undeclared persistent fact', () => {
    const input = transientResource(); input.beats[0].transientStates = ['later']; input.beats[0].actions = [];
    const result = expandTeachingAnimationTransientStates(input), playable = parseTeachingAnimationResource(result.resource, narration)!;
    expect(result.issues).toEqual([]); expect(playable).toBeDefined();
    expect(playable.beats[0].speechAnchor).toEqual({ quote: '先写条件', occurrence: 0 });
    expect(sampleTeachingAnimationNodeStates(playable, 0, 0).has('later')).toBe(true);
    expect(playable.beats.every(beat => beat.states?.some(({ nodeId }) => nodeId === 'source'))).toBe(true);
    // This exact expansion is not a semantic quality pass for the early result.
  });

  it.each([null, 0, false, {}, { beats: null }, resource()])('leaves legacy inputs without any transient declaration unchanged: %j', (input) => {
    const result = expandTeachingAnimationTransientStates(input);
    expect(result).toEqual({ resource: input, issues: [] }); expect(result.resource).toBe(input);
  });
});

describe('explicit authoring action groups', () => {
  it.each(['appear', 'fade', 'pop', 'highlight', 'draw'])('expands %s to exactly the same actions, diagnostics and sampled frames', (effect) => {
    const nodeIds = effect === 'draw' ? ['line', 'line2'] : ['source', 'token'];
    const parameters = { ...action(effect), ...(effect === 'draw' ? { from: 0, to: 1 } : {}) };
    const grouped = resource([{ ...parameters, nodeIds }]);
    const before = structuredClone(grouped);
    const explicit = resource(nodeIds.map((nodeId) => ({ ...parameters, nodeId })));
    const result = expandTeachingAnimationActionGroups(grouped);
    expect(result.issues).toEqual([]);
    expect(result.resource).toEqual(explicit);
    expect(grouped).toEqual(before);
    const actual = parseTeachingAnimationResource(result.resource, narration)!;
    const expected = parseTeachingAnimationResource(explicit, narration)!;
    expect(actual).toBeDefined(); expect(actual).toEqual(expected);
    expect(auditTeachingAnimationResource(actual)).toEqual(auditTeachingAnimationResource(expected));
    for (const eventDurationMs of [1500, 10000]) for (const [beatIndex, beat] of actual.beats.entries()) {
      const samples = teachingAnimationSampleProgresses(beat, eventDurationMs);
      expect(samples).toEqual(teachingAnimationSampleProgresses(expected.beats[beatIndex], eventDurationMs));
      for (const progress of [...samples, ...samples.toReversed()])
        expect(sampleTeachingAnimationNodeStates(actual, beatIndex, progress, eventDurationMs))
          .toEqual(sampleTeachingAnimationNodeStates(expected, beatIndex, progress, eventDurationMs));
    }
  });

  it('preserves author order, separate actions, complete keyframes and every unrelated field', () => {
    const single = { ...action('highlight'), nodeId: 'line', at: 0.6 };
    const grouped = resource([{ ...action(), nodeIds: ['token', 'source'] }, single]);
    Object.assign(grouped.beats[0], { keyframes: [{ at: 0, states: [{ nodeId: 'source', visible: false }, { nodeId: 'token' }] }],
      authorMetadata: { enabled: false, value: 0 } });
    const input = structuredClone(grouped);
    const result = expandTeachingAnimationActionGroups(grouped);
    const expected = structuredClone(grouped);
    expected.beats[0].actions = [{ ...action(), nodeId: 'token' }, { ...action(), nodeId: 'source' }, single];
    expect(result).toEqual({ resource: expected, issues: [] });
    expect(grouped).toEqual(input);
    expect((result.resource as typeof grouped).beats[0].actions[2]).toBe(single);
    expect((result.resource as typeof grouped).scene).toBe(grouped.scene);
    expect((result.resource as typeof grouped).beats[1]).toBe(grouped.beats[1]);
  });

  it('retains zero/false values and unknown parameters for the executable parser to reject', () => {
    const parameters = { ...action('appear'), optional: false, from: 0 };
    const result = expandTeachingAnimationActionGroups(resource([{ ...parameters, nodeIds: ['source', 'token'] }]));
    expect(result.issues).toEqual([]);
    expect((result.resource as ReturnType<typeof resource>).beats[0].actions).toEqual([
      { ...parameters, nodeId: 'source' }, { ...parameters, nodeId: 'token' },
    ]);
    // The shorthand cannot sanitize unsupported parameters into valid actions.
    expect(parseTeachingAnimationResource(result.resource)).toBeUndefined();
  });

  it.each([null, 0, false, {}, { beats: null }, resource(), resource([{ ...action('move'), nodeId: 'token', fromNodeId: 'source' }])])
    ('leaves non-grouped saved resources unchanged: %j', (value) => {
      expect(expandTeachingAnimationActionGroups(value)).toEqual({ resource: value, issues: [] });
      expect(expandTeachingAnimationActionGroups(value).resource).toBe(value);
    });

  it.each([
    { nodeIds: [] }, { nodeIds: 'source' }, { nodeIds: null }, { nodeIds: {} },
    { nodeIds: ['source', 'source'] }, { nodeIds: ['missing'] }, { nodeIds: [''] }, { nodeIds: [' source '] },
    { nodeIds: [false] }, { nodeIds: [0] }, { nodeIds: [null] }, { nodeIds: [[]] }, { nodeIds: Array(1) },
    { nodeIds: ['source'], nodeId: 'source' }, { nodeIds: ['source'], nodeId: undefined },
    ...['move', 'rotate', 'trace', 'bounce', undefined, false, ['pop']].map((effect) => ({ nodeIds: ['source'], effect })),
    { nodeIds: Array.from({ length: 161 }, () => 'source') },
  ])('rejects an invalid explicit group without partially changing the resource: %j', (change) => {
    const input = resource([{ ...action(), nodeIds: ['source'] }, { ...action(), ...change }]);
    const before = structuredClone(input);
    const result = expandTeachingAnimationActionGroups(input);
    expect(result.resource).toBe(input);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(input).toEqual(before);
    expect(parseTeachingAnimationResource(result.resource)).toBeUndefined();
  });

  it('requires the actions array and the actual compiled scene node identities', () => {
    const malformed = resource();
    Object.assign(malformed.beats[0], { actions: { ...action(), nodeIds: ['source'] } });
    expect(expandTeachingAnimationActionGroups(malformed).issues.join()).toContain('动作数组');
    expect(expandTeachingAnimationActionGroups(malformed).resource).toBe(malformed);
    const invalidScene = resource([{ ...action(), nodeIds: ['source'] }]);
    invalidScene.scene.html += '<script>unsafe</script>';
    expect(expandTeachingAnimationActionGroups(invalidScene).issues.join()).toContain('真实data-node');
    expect(expandTeachingAnimationActionGroups(invalidScene).resource).toBe(invalidScene);
    const duplicateScene = resource([{ ...action(), nodeIds: ['source'] }]);
    duplicateScene.scene.html += '<p data-node="source">重复身份</p>';
    expect(expandTeachingAnimationActionGroups(duplicateScene).resource).toBe(duplicateScene);
    expect(expandTeachingAnimationActionGroups(duplicateScene).issues.length).toBeGreaterThan(0);
  });

  it('keeps the existing 160-action and 40-beat limits after expansion', () => {
    const input = resource(Array.from({ length: 80 }, () => ({ ...action(), nodeIds: ['source', 'token'] })));
    const atLimit = expandTeachingAnimationActionGroups(input);
    expect(atLimit.issues).toEqual([]);
    expect((atLimit.resource as typeof input).beats[0].actions).toHaveLength(160);
    // The separate channel limit still rejects all those conflicting actions.
    expect(parseTeachingAnimationResource(atLimit.resource)).toBeUndefined();
    input.beats[0].actions.push({ ...action(), nodeId: 'line' });
    expect(expandTeachingAnimationActionGroups(input).issues.join()).toContain('超过160');
    expect(expandTeachingAnimationActionGroups(input).resource).toBe(input);
    input.beats = Array.from({ length: 41 }, (_, index) => ({ ...input.beats[0], id: `beat-${index}` }));
    expect(expandTeachingAnimationActionGroups(input).issues.join()).toContain('超过40');
    expect(expandTeachingAnimationActionGroups(input).resource).toBe(input);
  });

  it.each([
    [{ ...action(), nodeIds: ['source', 'token'] }, { ...action('fade'), nodeId: 'token' }],
    [{ ...action('draw'), nodeIds: ['source', 'line'] }],
    [{ ...action(), nodeIds: ['source', 'later'] }],
  ])('cannot make channel conflicts, non-SVG drawing or hidden targets executable: %j', (...actions) => {
    const result = expandTeachingAnimationActionGroups(resource(actions));
    expect(result.issues).toEqual([]);
    expect(parseTeachingAnimationResource(result.resource)).toBeUndefined();
  });

  it('does not display a missing controlled ancestor to make grouped child actions valid', () => {
    const input = resource([{ ...action(), nodeIds: ['source', 'token'] }]);
    input.scene.html = `<div data-node="phase">${input.scene.html}</div>`;
    const result = expandTeachingAnimationActionGroups(input);
    expect(result.issues).toEqual([]);
    expect(parseTeachingAnimationResource(result.resource)).toBeUndefined();
  });
});

describe('explicit authoring subtree withdrawals', () => {
  const phaseNarration = [{ id: 's', text: '先写条件。两边同除。得到结果。复看算式。再次推导。返回课件。' }];
  const phaseResource = () => {
    const base = resource();
    const beat = (id: string, quote: string, stateChanges: Record<string, unknown>) => ({ ...base.beats[0], id,
      speechAnchor: { quote }, states: undefined, stateChanges, actions: [] as unknown[] });
    return { ...base, manuscriptFingerprint: animationManuscriptFingerprint(phaseNarration),
      scene: { html: '<main><p data-node="retained">除数2不为零</p><section data-node="phase"><div data-node="equation" data-math="2(x+3)=14"></div><div data-node="division"><p data-node="operation">两边同除2</p><div data-node="result" data-math="x+3=7"></div></div></section><p data-node="review" data-math="x+3=7"></p></main>',
        css: 'main{display:grid;gap:24px}section{display:grid;gap:24px}p{font-size:32px}' },
      beats: [beat('given', '先写条件', { show: ['retained', 'phase', 'equation'], hide: [] }),
        beat('divide', '两边同除', { show: ['division', 'operation', 'result'], hide: ['equation'] }),
        beat('collapse', '得到结果', { show: ['review'], hide: [], hideSubtrees: ['phase'] }),
        beat('restore-phase', '复看算式', { show: ['phase'], hide: ['review'] }),
        beat('restore-equation', '再次推导', { show: ['equation'], hide: [] })],
    };
  };
  const complete = (value: unknown) => {
    const result = expandTeachingAnimationStateChanges(value);
    expect(result.issues).toEqual([]);
    const parsed = parseTeachingAnimationResource(result.resource, phaseNarration);
    expect(parsed).toBeDefined(); return parsed!;
  };

  it('withdraws only explicitly named real subtrees and keeps siblings and original input intact', () => {
    const input = phaseResource(), before = structuredClone(input);
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result.issues).toEqual([]);
    const expected = structuredClone(input);
    expected.beats[2].stateChanges = { show: ['review'], hide: ['phase', 'equation', 'division', 'operation', 'result'] };
    expect(result.resource).toEqual(expected);
    expect(input).toEqual(before);
    const actual = complete(result.resource);
    expect(actual.beats[2].states).toEqual([{ nodeId: 'retained' }, { nodeId: 'review' }]);
    expect(actual.beats[3].states).toEqual([{ nodeId: 'retained' }, { nodeId: 'phase' }]);
    expect(actual.beats[4].states).toEqual([{ nodeId: 'retained' }, { nodeId: 'phase' }, { nodeId: 'equation' }]);
    expect(actual.beats[4].states?.some(({ nodeId }) => ['division', 'operation', 'result'].includes(nodeId))).toBe(false);
  });

  it('unions overlapping subtrees with existing hide in stable author and DOM order', () => {
    const input = phaseResource();
    input.beats[2].stateChanges = { hide: ['result', 'equation'], hideSubtrees: ['division', 'phase'] };
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result.issues).toEqual([]);
    expect((result.resource as typeof input).beats[2].stateChanges).toEqual({
      hide: ['result', 'equation', 'division', 'operation', 'phase'],
    });
    expect(input.beats[2].stateChanges).toEqual({ hide: ['result', 'equation'], hideSubtrees: ['division', 'phase'] });
    const leaf = phaseResource(); leaf.beats[2].stateChanges = { hideSubtrees: ['equation'] };
    expect((expandTeachingAnimationSubtreeHides(leaf).resource as typeof leaf).beats[2].stateChanges)
      .toEqual({ hide: ['equation'] });
  });

  it('matches explicit complete-state playback at every existing sample, action boundary and reverse seek', () => {
    const input = phaseResource();
    input.beats[0].actions = [{ nodeId: 'equation', ...action('pop'), at: 0.2 }];
    Object.assign(input.beats[2], { keyframes: [{ at: 0, states: ['retained', 'phase', 'division', 'operation', 'result'].map((nodeId) => ({ nodeId })) },
      { at: 0.5, states: [{ nodeId: 'retained' }] }] });
    const expected = phaseResource();
    expected.beats[0].actions = input.beats[0].actions;
    Object.assign(expected.beats[2], { keyframes: structuredClone((input.beats[2] as typeof input.beats[2] & { keyframes: unknown[] }).keyframes) });
    expected.beats[2].stateChanges = { show: ['review'], hide: ['phase', 'equation', 'division', 'operation', 'result'] };
    const expanded = expandTeachingAnimationSubtreeHides(input);
    expect(expanded.issues).toEqual([]);
    const actual = complete(expanded.resource), reference = complete(expected);
    expect(actual).toEqual(reference);
    expect(auditTeachingAnimationResource(actual)).toEqual(auditTeachingAnimationResource(reference));
    for (const eventDurationMs of [1500, 10000]) for (const [beatIndex, beat] of actual.beats.entries()) {
      const samples = teachingAnimationSampleProgresses(beat, eventDurationMs);
      expect(samples).toEqual(teachingAnimationSampleProgresses(reference.beats[beatIndex], eventDurationMs));
      for (const progress of [...samples, ...samples.toReversed()])
        expect(sampleTeachingAnimationNodeStates(actual, beatIndex, progress, eventDurationMs))
          .toEqual(sampleTeachingAnimationNodeStates(reference, beatIndex, progress, eventDurationMs));
    }
  });

  it('never interprets ordinary hide as a subtree withdrawal or clears old child state on later parent show', () => {
    const input = phaseResource();
    input.beats[2].stateChanges = { show: ['review'], hide: ['phase'] };
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result).toEqual({ resource: input, issues: [] }); expect(result.resource).toBe(input);
    const parsed = complete(result.resource);
    expect(parsed.beats[2].states?.map(({ nodeId }) => nodeId)).toEqual(['retained', 'division', 'operation', 'result', 'review']);
    expect(parsed.beats[3].states?.map(({ nodeId }) => nodeId)).toEqual(['retained', 'division', 'operation', 'result', 'phase']);
    expect(sampleTeachingAnimationNodeStates(parsed, 3, 0).has('operation')).toBe(true);
  });

  it('does not show an ancestor when an explicit child is shown after withdrawal', () => {
    const input = phaseResource();
    input.beats[3].stateChanges = { show: ['equation'], hide: ['review'] };
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result.issues).toEqual([]);
    const expanded = expandTeachingAnimationStateChanges(result.resource).resource as ReturnType<typeof resource>;
    expect(expanded.beats[3].states?.map(({ nodeId }) => nodeId)).toEqual(['retained', 'equation']);
  });

  it.each([null, 0, false, {}, { beats: null }, resource()])('preserves the exact old object when no hideSubtrees field is present: %j', (input) => {
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result).toEqual({ resource: input, issues: [] }); expect(result.resource).toBe(input);
  });

  it.each([null, undefined, false, 'phase', {}, [null], [false], [0], [[]], [''], [' phase '], ['missing'],
    ['phase', 'phase'], Array(1), Array.from({ length: 161 }, () => 'phase')])
    ('retains the whole original resource and diagnostic for malformed subtree roots: %j', (hideSubtrees) => {
      const input = phaseResource(), original = structuredClone(input);
      input.beats[1].stateChanges = { hideSubtrees: ['equation'] }; // Earlier valid withdrawal must not be partially committed.
      input.beats[2].stateChanges = { hideSubtrees };
      const before = structuredClone(input), result = expandTeachingAnimationSubtreeHides(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0);
      expect(input).toEqual(before); expect(original.beats[2].stateChanges.hideSubtrees).toEqual(['phase']);
    });

  it.each(['phase', 'division', 'operation', 'result'])('rejects a simultaneous explicit show of withdrawn node %s', (nodeId) => {
    const input = phaseResource(); input.beats[2].stateChanges.show = [nodeId];
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result.resource).toBe(input); expect(result.issues.join()).toContain('冲突');
  });

  it.each([{ hide: null }, { show: 'review' }, { hide: ['result', 'result'] }, { hide: ['missing'] }, { show: ['review', 'review'] }])
    ('does not sanitize malformed explicit show/hide while expanding a subtree: %j', (fields) => {
      const input = phaseResource(); Object.assign(input.beats[2].stateChanges, fields);
      const result = expandTeachingAnimationSubtreeHides(input);
      expect(result.resource).toBe(input); expect(result.issues.length).toBeGreaterThan(0);
    });

  it('retains all unrelated stateChanges fields so the existing validator can report them', () => {
    const input = phaseResource(); Object.assign(input.beats[2].stateChanges, { opacity: 0, arbitrary: false });
    const result = expandTeachingAnimationSubtreeHides(input);
    expect(result.issues).toEqual([]);
    expect((result.resource as typeof input).beats[2].stateChanges).toMatchObject({ opacity: 0, arbitrary: false });
    expect(expandTeachingAnimationStateChanges(result.resource).issues.join()).toContain('只能含show/hide');
    const empty = phaseResource(); empty.beats[2].stateChanges = { hideSubtrees: [] };
    expect((expandTeachingAnimationSubtreeHides(empty).resource as typeof empty).beats[2].stateChanges).toEqual({ hide: [] });
  });

  it('cannot infer hierarchy from an invalid scene or merge duplicate scene identities', () => {
    const invalid = phaseResource(); invalid.scene.html += '<script>unsafe</script>';
    expect(expandTeachingAnimationSubtreeHides(invalid).resource).toBe(invalid);
    expect(expandTeachingAnimationSubtreeHides(invalid).issues.join()).toContain('真实data-node层级');
    const duplicate = phaseResource(); duplicate.scene.html += '<p data-node="phase">重复身份</p>';
    expect(expandTeachingAnimationSubtreeHides(duplicate).resource).toBe(duplicate);
    expect(expandTeachingAnimationSubtreeHides(duplicate).issues.length).toBeGreaterThan(0);
  });
});
