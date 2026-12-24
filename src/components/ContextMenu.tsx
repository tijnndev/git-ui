import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";

// ── Types ──────────────────────────────────────────────────────────────────────

export interface MenuAction {
  label: string;
  icon?: React.ReactNode;
  /** Small muted text on the right. */
  hint?: string;
  tooltip?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  submenu?: MenuEntry[];
}

export type MenuEntry = MenuAction | "separator" | false | "" | null | undefined;

type OpenMenu = (e: React.MouseEvent, items: MenuEntry[], title?: string) => void;

interface Level {
  items: (MenuAction | "separator")[];
  /** Point (root) or parent row (submenu) to open from. */
  anchor: { left: number; right: number; top: number };
  parentIndex: number;
}

const EXIT_MS = 110;
const SUBMENU_DELAY_MS = 130;

const ContextMenuContext = createContext<OpenMenu | null>(null);

export function useContextMenu(): OpenMenu {
  const open = useContext(ContextMenuContext);
  if (!open) throw new Error("useContextMenu must be used inside <ContextMenuProvider>");
  return open;
}

/** Drop empty entries and separators that would be first, last or doubled. */
function clean(entries: MenuEntry[]): (MenuAction | "separator")[] {
  const out: (MenuAction | "separator")[] = [];
  for (const e of entries) {
    if (!e || (e === "separator" && (out.length === 0 || out[out.length - 1] === "separator"))) continue;
    out.push(e);
  }
  if (out[out.length - 1] === "separator") out.pop();
  return out;
}

// ── Provider ───────────────────────────────────────────────────────────────────

export function ContextMenuProvider({ children }: { children: React.ReactNode }) {
  const [menu, setMenu] = useState<{ id: number; level: Level; title?: string } | null>(null);
  const nextId = useRef(0);

  const open = useCallback<OpenMenu>((e, items, title) => {
    e.preventDefault();
    e.stopPropagation();
    const cleaned = clean(items);
    if (cleaned.length === 0) return;
    let { clientX: x, clientY: y } = e;
    if (e.type !== "contextmenu" || (x === 0 && y === 0)) {
      // Opened from a button or the keyboard: hang below the element.
      const r = e.currentTarget.getBoundingClientRect();
      x = r.left;
      y = r.bottom + 4;
    }
    setMenu({ id: nextId.current++, title, level: { items: cleaned, anchor: { left: x, right: x, top: y }, parentIndex: -1 } });
  }, []);

  // The webview's own menu (Reload, Save as…) makes no sense in this app. Keep it for
  // text fields and selected text, where it offers copy and paste.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const editable = (e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]");
      if (!editable && !window.getSelection()?.toString()) e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const close = useCallback((id: number) => setMenu((m) => (m?.id === id ? null : m)), []);

  return (
    <ContextMenuContext.Provider value={open}>
      {children}
      {menu && createPortal(
        <Menu key={menu.id} root={menu.level} title={menu.title} onClosed={() => close(menu.id)} />,
        document.body,
      )}
    </ContextMenuContext.Provider>
  );
}

// ── Menu (root panel + open submenus) ──────────────────────────────────────────

function Menu({ root, title, onClosed }: { root: Level; title?: string; onClosed: () => void }) {
  const [levels, setLevels] = useState<Level[]>([root]);
  /** Highlighted row per level, -1 for none. */
  const [active, setActive] = useState<number[]>([-1]);
  const [closing, setClosing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();

  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  const dismiss = useCallback(() => setClosing(true), []);

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => onClosedRef.current(), EXIT_MS);
    return () => clearTimeout(t);
  }, [closing]);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const openSubmenu = useCallback((depth: number, index: number, focusFirst: boolean) => {
    const item = levels[depth]?.items[index];
    const row = containerRef.current?.querySelector(`[data-row="${depth}-${index}"]`);
    if (!item || item === "separator" || !item.submenu || item.disabled || !row) return;
    const r = row.getBoundingClientRect();
    const items = clean(item.submenu);
    const level: Level = { items, anchor: { left: r.left, right: r.right, top: r.top - 5 }, parentIndex: index };
    setLevels((ls) => [...ls.slice(0, depth + 1), level]);
    const first = focusFirst ? items.findIndex((i) => i !== "separator" && !i.disabled) : -1;
    setActive((a) => [...a.slice(0, depth), index, first]);
  }, [levels]);

  const activate = useCallback((depth: number, index: number) => {
    const item = levels[depth]?.items[index];
    if (!item || item === "separator" || item.disabled || closing) return;
    if (item.submenu) {
      openSubmenu(depth, index, false);
      return;
    }
    dismiss();
    item.onClick?.();
  }, [levels, closing, openSubmenu, dismiss]);

  const hover = useCallback((depth: number, index: number) => {
    clearTimeout(hoverTimer.current);
    setActive((a) => (a[depth] === index ? a : [...a.slice(0, depth), index, ...a.slice(depth + 1)]));
    if (levels[depth + 1]?.parentIndex === index) return;
    hoverTimer.current = setTimeout(() => {
      const item = levels[depth]?.items[index];
      if (item && item !== "separator" && item.submenu) openSubmenu(depth, index, false);
      else {
        setLevels((ls) => ls.slice(0, depth + 1));
        setActive((a) => a.slice(0, depth + 1));
      }
    }, SUBMENU_DELAY_MS);
  }, [levels, openSubmenu]);

  // Close on any interaction outside the menu.
  useEffect(() => {
    const outside = (e: Event) => {
      if (!containerRef.current?.contains(e.target as Node)) dismiss();
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("wheel", outside, { capture: true, passive: true });
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [dismiss]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (closing) return;
      // Keys act on the deepest level that has a highlighted row.
      let depth = levels.length - 1;
      while (depth > 0 && (active[depth] ?? -1) < 0) depth--;
      const items = levels[depth].items;
      const current = active[depth] ?? -1;

      const move = (step: 1 | -1) => {
        let i = current;
        if (i < 0) i = step === 1 ? -1 : items.length;
        for (let n = 0; n < items.length; n++) {
          i = (i + step + items.length) % items.length;
          const it = items[i];
          if (it !== "separator" && !it.disabled) break;
        }
        setLevels((ls) => ls.slice(0, depth + 1));
        setActive((a) => [...a.slice(0, depth), i]);
      };

      switch (e.key) {
        case "ArrowDown": move(1); break;
        case "ArrowUp": move(-1); break;
        case "ArrowRight": openSubmenu(depth, current, true); break;
        case "ArrowLeft":
          if (depth > 0) {
            setLevels((ls) => ls.slice(0, depth));
            setActive((a) => a.slice(0, depth));
          }
          break;
        case "Enter":
        case " ": {
          const item = items[current];
          if (item && item !== "separator" && item.submenu) openSubmenu(depth, current, true);
          else activate(depth, current);
          break;
        }
        case "Escape":
        case "Tab": dismiss(); break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [levels, active, closing, openSubmenu, activate, dismiss]);

  return (
    <div ref={containerRef} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {levels.map((level, depth) => (
        <Panel
          key={`${depth}-${level.parentIndex}`}
          level={level}
          depth={depth}
          title={depth === 0 ? title : undefined}
          active={active[depth] ?? -1}
          openChild={levels[depth + 1]?.parentIndex ?? -1}
          closing={closing}
          onHover={hover}
          onActivate={activate}
        />
      ))}
    </div>
  );
}

// ── One panel ──────────────────────────────────────────────────────────────────

interface PanelProps {
  level: Level;
  depth: number;
  title?: string;
  active: number;
  openChild: number;
  closing: boolean;
  onHover: (depth: number, index: number) => void;
  onActivate: (depth: number, index: number) => void;
}

function Panel({ level, depth, title, active, openChild, closing, onHover, onActivate }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const { anchor, items } = level;

  // Measure first, then keep the panel inside the window. It grows out of the corner
  // nearest to the pointer.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const margin = 6;
    const { offsetWidth: w, offsetHeight: h } = el;
    const overlap = depth === 0 ? 0 : 4;
    const flipX = anchor.right - overlap + w > window.innerWidth - margin;
    const flipY = depth === 0 && anchor.top + h > window.innerHeight - margin && anchor.top - h > margin;
    const left = flipX ? anchor.left + overlap - w : anchor.right - overlap;
    const top = flipY ? anchor.top - h : Math.min(anchor.top, window.innerHeight - margin - h);
    setPos({
      left: Math.max(margin, left),
      top: Math.max(margin, top),
      origin: `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`,
    });
  }, [anchor, depth, items]);

  const hasIcons = useMemo(() => items.some((i) => i !== "separator" && i.icon), [items]);

  return (
    <div
      ref={ref}
      role="menu"
      className={`ctx-menu${pos ? " open" : ""}${closing ? " closing" : ""}`}
      style={pos ? { left: pos.left, top: pos.top, transformOrigin: pos.origin } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {title && <div className="ctx-menu-title" title={title}>{title}</div>}
      {items.map((item, i) => {
        const style = { "--i": Math.min(i, 12) } as React.CSSProperties;
        if (item === "separator") return <div key={i} role="separator" className="ctx-menu-separator" style={style} />;
        const highlighted = active === i || openChild === i;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-row={`${depth}-${i}`}
            aria-haspopup={item.submenu ? "menu" : undefined}
            aria-expanded={item.submenu ? openChild === i : undefined}
            aria-disabled={item.disabled || undefined}
            className={`ctx-menu-item${highlighted && !item.disabled ? " active" : ""}${item.danger ? " danger" : ""}`}
            style={style}
            title={item.tooltip}
            onMouseEnter={() => onHover(depth, i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onActivate(depth, i)}
          >
            {hasIcons && <span className="ctx-menu-icon">{item.icon}</span>}
            <span className="ctx-menu-label">{item.label}</span>
            {item.hint && <span className="ctx-menu-hint">{item.hint}</span>}
            {item.submenu && <ChevronRight size={12} className="ctx-menu-chevron" />}
          </button>
        );
      })}
    </div>
  );
}
