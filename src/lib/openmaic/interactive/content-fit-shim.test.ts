// Measurement cases adapted from THU-MAIC/OpenMAIC c8f2e91a.
// Copyright (c) 2026 THU-MAIC. MIT license, see licenses/OpenMAIC-MIT.txt.
import { afterEach, expect, it, vi } from 'vitest';
import { patchHtmlForIframe } from '../utils/iframe';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('confirms clipping, skips concealed and separately scrollable content and accepts only current parent commands', () => {
  vi.useFakeTimers();
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const child = frame.contentWindow!;
  const doc = child.document;
  const source = '<main style="overflow-x:hidden;overflow-y:hidden"><section></section><aside></aside></main>'
    + '<article style="overflow-y:auto"><span></span></article>';
  doc.documentElement.innerHTML = patchHtmlForIframe(source, { documentRevision: 'v1' });
  const box = (selector: string, x: number, width: number, height: number) => {
    const el = doc.querySelector(selector)!;
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 0, width, height));
  };
  box('body', 0, 1024, 768);
  box('main', 0, 1024, 768);
  box('section', 20, 1300, 900);
  box('aside', 2000, 1500, 1500);
  box('article', 0, 100, 80);
  box('span', 0, 100, 3000);
  const scroller = doc.scrollingElement ?? doc.documentElement;
  const scroll = vi.fn();
  Object.assign(scroller, { scrollBy: scroll });
  const post = vi.spyOn(child.parent, 'postMessage').mockImplementation(() => {});
  const code = doc.querySelector('script[data-iframe-content-fit-shim]')!.textContent!;
  new Function('window', 'document', code)(child, doc);
  const send = (source: Window, documentRevision: string, scroll = false) => {
    child.dispatchEvent(new MessageEvent('message', {
      source, data: { documentRevision, __maicFitReportRequest: !scroll, __maicFitScrollBy: scroll },
    }));
  };
  send(child.parent, 'v1');
  vi.advanceTimersByTime(200);
  expect(post).not.toHaveBeenCalled();
  vi.advanceTimersByTime(400);
  expect(post).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'content-extent', documentRevision: 'v1', contentWidth: 1320, contentHeight: 900,
  }), '*');
  send(child, 'v1', true);
  send(child.parent, 'v0', true);
  expect(scroll).not.toHaveBeenCalled();
  send(child.parent, 'v1', true);
  expect(scroll).toHaveBeenCalledOnce();
});
