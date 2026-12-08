import { Component } from "obsidian";
import type { NotePosition } from "./model";
import type { RowAtPoint } from "./positions";

const SCROLL_EDGE = 44;
const SCROLL_STEP = 20;

export class ExcerptDrag extends Component {
  private finish?: () => void;

  cancel() {
    this.finish?.();
  }

  onunload() {
    this.cancel();
  }

  start(event: PointerEvent, card: HTMLElement, scroller: HTMLElement, rowAtPoint: RowAtPoint,
    move: (position: NotePosition) => Promise<void>, report: (error: unknown) => void) {
    if (event.button !== 0 || !event.isPrimary) return;
    const pane = card.closest<HTMLElement>(".view-content");
    const doc = card.ownerDocument;
    const browser = doc.defaultView;
    if (!pane || !browser) return;
    this.cancel();
    const session = new Component();
    session.load();
    const pointer = event.pointerId;
    const start = { x: event.clientX, y: event.clientY };
    const rect = card.getBoundingClientRect();
    let x = start.x;
    let y = start.y;
    let frame = 0;
    let ghost: HTMLElement | undefined;
    let line: HTMLElement | undefined;

    const cleanup = () => {
      this.finish = undefined;
      session.unload();
      ghost?.remove();
      line?.remove();
      card.removeClass("excerpt-dragging");
      if (frame) browser.cancelAnimationFrame(frame);
      if (pane.hasPointerCapture(pointer)) pane.releasePointerCapture(pointer);
    };
    this.finish = cleanup;

    const hit = (scroll: boolean) => {
      const bounds = scroller.getBoundingClientRect();
      const inside = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
      if (!inside) return;
      if (scroll) {
        if (y < bounds.top + SCROLL_EDGE) scroller.scrollTop -= Math.min(SCROLL_STEP, (bounds.top + SCROLL_EDGE - y) / 4);
        if (y > bounds.bottom - SCROLL_EDGE) scroller.scrollTop += Math.min(SCROLL_STEP, (y - bounds.bottom + SCROLL_EDGE) / 4);
      }
      const point = rowAtPoint(x, y);
      return point && point.y >= bounds.top - 1 && point.y <= bounds.bottom + 1 ? point : undefined;
    };
    const draw = (scroll: boolean) => {
      if (!line) return;
      const point = hit(scroll);
      line.hidden = !point;
      if (!point) return;
      const left = Math.max(point.left, scroller.getBoundingClientRect().left);
      const right = Math.min(point.right, scroller.getBoundingClientRect().right);
      line.setCssProps({ "--excerpt-x": `${left}px`, "--excerpt-y": `${point.y}px`, "--excerpt-width": `${Math.max(0, right - left)}px` });
    };
    const tick = () => {
      if (!scroller.isConnected || scroller.getClientRects().length === 0) {
        cleanup();
        return;
      }
      draw(true);
      frame = browser.requestAnimationFrame(tick);
    };
    session.registerDomEvent(pane, "pointermove", ev => {
      if (pointer !== ev.pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      if (!ghost && Math.hypot(x - start.x, y - start.y) >= 5) {
        const clone = card.cloneNode(true) as HTMLElement;
        clone.removeAttribute("data-excerpt-id");
        clone.removeAttribute("data-excerpt-path");
        for (const element of clone.querySelectorAll("[id]")) element.removeAttribute("id");
        ghost = doc.body.createDiv({ cls: "excerpt-drag-preview markdown-rendered", attr: { "aria-hidden": "true", inert: "" } });
        ghost.appendChild(clone);
        ghost.setCssProps({ "--excerpt-width": `${rect.width}px` });
        line = doc.body.createDiv({ cls: "excerpt-drop-line", attr: { "aria-hidden": "true" } });
        card.addClass("excerpt-dragging");
        frame = browser.requestAnimationFrame(tick);
      }
      ghost?.setCssProps({ "--excerpt-x": `${rect.left + x - start.x}px`, "--excerpt-y": `${rect.top + y - start.y}px` });
      draw(false);
    });
    session.registerDomEvent(pane, "pointerup", ev => {
      if (pointer !== ev.pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      const point = ghost && hit(false);
      cleanup();
      if (point) void move(point.position).catch(report);
    });
    session.registerDomEvent(pane, "pointercancel", ev => { if (pointer === ev.pointerId) cleanup(); });
    session.registerDomEvent(pane, "lostpointercapture", ev => {
      if (pointer === ev.pointerId && ev.target === pane) cleanup();
    });
    session.registerDomEvent(browser, "blur", cleanup);
    pane.setPointerCapture(pointer);
  }
}
