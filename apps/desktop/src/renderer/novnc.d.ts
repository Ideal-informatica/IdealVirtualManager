declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: unknown, options?: Record<string, unknown>);
    viewOnly: boolean; scaleViewport: boolean; resizeSession: boolean; clipViewport: boolean; focusOnClick: boolean; showDotCursor: boolean;
    disconnect(): void; sendCtrlAltDel(): void; clipboardPasteFrom(text: string): void; focus(): void; blur(): void;
  }
}
