"use strict";
(() => {
  // src/content/overlay-host.ts
  var g = globalThis;
  if (!g.__askFeynmanOverlayReady) {
    g.__askFeynmanOverlayReady = !0;
    let current = null, remove = () => {
      current?.host.remove(), current = null, window.removeEventListener("keydown", onKey, !0);
    }, onKey = (e) => {
      e.key === "Escape" && current && (e.stopPropagation(), e.preventDefault(), chrome.runtime.sendMessage({ type: "region-cancel", session: current.session }).catch(() => {
      }), remove());
    };
    g.__askFeynmanOverlay = (session) => {
      remove(), g.__askFeynmanOverlayScroll = { x: scrollX, y: scrollY };
      let host = document.createElement("div");
      host.setAttribute("style", "all: initial; position: fixed; inset: 0; z-index: 2147483647;");
      let root = host.attachShadow({ mode: "closed" }), frame = document.createElement("iframe");
      frame.src = chrome.runtime.getURL("overlay.html") + "#" + encodeURIComponent(session), frame.title = "Ask Feynman region selection", frame.setAttribute("allowtransparency", "true"), frame.setAttribute(
        "style",
        "position: fixed; inset: 0; width: 100%; height: 100%; border: 0; margin: 0; padding: 0; background: transparent; color-scheme: normal;"
      ), root.appendChild(frame), (document.documentElement || document.body).appendChild(host), current = { session, frame, host }, window.addEventListener("keydown", onKey, !0), frame.addEventListener("load", () => frame.focus());
    }, chrome.runtime.onMessage.addListener((msg) => {
      msg?.type === "af-overlay-close" && current && msg.session === current.session && remove();
    });
  }
})();
