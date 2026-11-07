import {describe,expect,it} from 'vitest';
import {DiagramValidationError,DiagramAllocationError} from '@openmaic/generation';
import {invalidGeneratedOutput} from './generated-output-retry';
import {contextualizeGenerationError} from './generation-retry';
import {isLocalGenerationFailure} from './local-generation-failures';

describe('local page failure boundary',()=>{
  it.each([
    new DiagramValidationError('diagram-edge-endpoint','unknown source','page'),
    new DiagramAllocationError('complete graph cannot fit'),
    invalidGeneratedOutput(new Error('invalid quiz schema'),'page'),
    Object.assign(new Error('text cannot fit'),{name:'TextLayoutError'}),
    Object.assign(new Error('missing actual interactive target'),{code:'COURSE_GENERATION_INTERACTIVE_RUNTIME_INVALID'}),
  ])('continues explicit local contracts through page wrappers: %s',(failure)=>{
    expect(isLocalGenerationFailure(contextualizeGenerationError(failure,'Scene page content'))).toBe(true);
  });
  it.each([
    new TypeError('unknown compiler bug'),new Error('database unavailable'),new DOMException('cancelled','AbortError'),
    ...['P1001','LLM_RESPONSE_PERSISTENCE_FAILED','GENERATION_JOB_EXECUTION_LOST','SOURCE_CHANGED','ECONNRESET','LLM_STREAM_TRUNCATED']
      .map(code=>Object.assign(new Error(code),{code})),
    Object.assign(new Error('provider rejected'),{status:429}),
  ])('never treats unknown, storage, identity, transport or cancellation errors as local: %s',(failure)=>{
    expect(isLocalGenerationFailure(contextualizeGenerationError(failure,'Scene page content'))).toBe(false);
  });
  it('lets every strict nested cause override a local wrapper and honors the authoring infrastructure boundary',()=>{
    const storage=Object.assign(new Error('save failed'),{code:'P1001'});
    const wrapper=Object.assign(new Error('layout'),{code:'diagram-geometry',cause:storage});
    expect(isLocalGenerationFailure(wrapper)).toBe(false);
    const local=invalidGeneratedOutput(new Error('not a body'),'page');
    expect(isLocalGenerationFailure(contextualizeGenerationError(local,'page'),new Set([local]))).toBe(false);
    expect(isLocalGenerationFailure(new AggregateError([local,storage],'combined'))).toBe(false);
  });
});
