// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({schedule:vi.fn(),image:vi.fn(),video:vi.fn(),fetch:vi.fn()}));
vi.mock('@/lib/course-generation/shared-provider-quota',()=>({withScheduledProviderCall:mocks.schedule,publishCurrentProviderResult:async()=>{}}));
vi.mock('../media/adapters/seedream-adapter',()=>({generateWithSeedream:mocks.image,testSeedreamConnectivity:vi.fn()}));
vi.mock('../media/adapters/seedance-adapter',()=>({generateWithSeedance:mocks.video,testSeedanceConnectivity:vi.fn()}));
vi.mock('@openmaic/lib/server/proxy-fetch',()=>({proxyFetch:mocks.fetch}));
import { generateTTS } from '../audio/tts-providers';
import { generateImage } from '../media/image-providers';
import { generateVideo } from '../media/video-providers';
beforeEach(()=>{vi.clearAllMocks();mocks.schedule.mockImplementation((_request:unknown,work:()=>Promise<unknown>)=>work());});
it('applies shared account/model quota at all three central provider entrypoints',async()=>{
  mocks.image.mockResolvedValue({url:'https://result/image',width:10,height:10});mocks.video.mockResolvedValue({url:'https://result/video'});
  mocks.fetch.mockResolvedValue(new Response(new Uint8Array([1]),{headers:{'Content-Type':'audio/mpeg'}}));
  const config={apiKey:'test-secret',baseUrl:'https://vendor.example.test/v1///'};
  await generateImage({...config,providerId:'seedream',model:'image-model'},{prompt:'Keep complete prompt'});
  await generateVideo({...config,providerId:'seedance',model:'video-model'},{prompt:'Keep all motion requirements'});
  await generateTTS({...config,providerId:'openai-tts',modelId:'tts-model',voice:'voice'},'Keep complete narration');
  expect(mocks.schedule.mock.calls.map(([request])=>[request.kind,request.modelId,request.accountKey])).toEqual([
    ['image','image-model','["https://vendor.example.test/v1","test-secret"]'],
    ['video','video-model','["https://vendor.example.test/v1","test-secret"]'],
    ['tts','tts-model','["https://vendor.example.test/v1","test-secret"]'],
  ]);
  expect(mocks.image).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({prompt:'Keep complete prompt'}));
  expect(mocks.video).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({prompt:'Keep all motion requirements'}));
  expect(JSON.parse(mocks.fetch.mock.calls[0]![1].body)).toMatchObject({model:'tts-model',input:'Keep complete narration'});
});
it('does not reserve provider quota for an already cancelled browser request',async()=>{
  const controller=new AbortController();controller.abort();
  await expect(generateImage({providerId:'seedream',apiKey:'secret'},{prompt:'cancelled',signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
  await expect(generateVideo({providerId:'seedance',apiKey:'secret'},{prompt:'cancelled',signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
  await expect(generateTTS({providerId:'openai-tts',apiKey:'secret',voice:'voice',signal:controller.signal},'cancelled')).rejects.toMatchObject({name:'AbortError'});
  expect(mocks.schedule).not.toHaveBeenCalled();
});
