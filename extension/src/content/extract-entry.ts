// Injected with chrome.scripting.executeScript({files}) into a frame. It only
// defines functions in the extension's isolated world; the service worker
// calls them in a second executeScript.
//   __askFeynmanExtract()        the selected text in this frame, plus its page context
//                                and the page measurements for the page check
//   __askFeynmanRegionPage(rect) the same around a region of the frozen top frame
import { extractSelection } from './extract';
import { pageGate, regionPageContext, textPageContext } from './page';
import type { ViewportRect } from '../shared/protocol';

type Api = {
  __askFeynmanExtract: () => unknown;
  __askFeynmanRegionPage: (rect: ViewportRect) => unknown;
  __askFeynmanOverlayScroll?: { x: number; y: number };
};
const g = globalThis as unknown as Api;

g.__askFeynmanExtract = () => {
  try {
    const x = extractSelection(document);
    if (!x) return null;
    const { blocks, ...rest } = x;
    let page;
    try {
      page = blocks ? textPageContext(document, blocks[0], blocks[1]) : undefined;
    } catch {
      page = undefined; // the selection still works without its surroundings
    }
    return { ...rest, page, gate: safeGate() };
  } catch (e) {
    return { error: String(e) };
  }
};

g.__askFeynmanRegionPage = (rect: ViewportRect) => {
  try {
    // overlay-host.ts records the scroll offset at the moment the page was frozen.
    const page = regionPageContext(document, rect, g.__askFeynmanOverlayScroll ?? { x: scrollX, y: scrollY });
    return { page, gate: safeGate() };
  } catch {
    return { gate: safeGate() };
  }
};

function safeGate() {
  try {
    return pageGate(document);
  } catch {
    return undefined; // the backend then has only the title and address to go on
  }
}
