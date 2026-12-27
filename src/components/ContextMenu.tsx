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

export interface MenuContent {
  items: MenuEntry[];
  title?: string;
}

/** An entry with a key that survives updates; a null action is a separator. */
interface Row {
  key: string;
  action: MenuAction | null;
}

/** Point (root) or parent row (submenu) to open from. */
interface Anchor {
  left: number;
  right: number;
  top: number;
}

interface Submenu {
  parentKey: string;
  anchor: Anchor;
}

interface Level {
  rows: Row[];
  anchor: Anchor;
  parentKey?: string;
}

interface MenuController {
  open: (anchor: Anchor, content: MenuContent) => number;
  /** Replace the content of an open menu; null closes it. */
  update: (id: number, content: MenuContent | null) => void;
  isOpen: (id: number) => boolean;
}

const EXIT_MS = 110;
const SUBMENU_DELAY_MS = 130;

const ContextMenuContext = createContext<MenuController | null>(null);

/** Returns a function that opens a menu. An open menu stays live: `build` runs again after
 *  every render of the calling component, so labels, disabled states and actions never go
 *  stale. Pass what identifies the target as arguments, look up its current state inside
 *  `build`, and return null when it is gone: that closes the menu. */
export function useContextMenu<A extends unknown[]>(build: (...args: A) => MenuContent | null) {
  const controller = useContext(ContextMenuContext);
  if (!controller) throw new Error("useContextMenu must be used inside <ContextMenuProvider>");

  const buildRef = useRef(build);
  const opened = useRef<{ id: number; args: A } | null>(null);

  useLayoutEffect(() => {
    buildRef.current = build;
    if (!opened.current) return;
    const { id, args } = opened.current;
    if (!controller.isOpen(id)) { opened.current = null; return; }
    const content = build(...args);
    controller.update(id, content && toRows(content.items).length > 0 ? content : null);
  });

  // The actions belong to this component, so the menu goes away with it.
  useEffect(() => () => {
    if (opened.current) controller.update(opened.current.id, null);
  }, [controller]);

  return useCallback((e: React.MouseEvent, ...args: A) => {
    e.preventDefault();
    e.stopPropagation();
    const content = buildRef.current(...args);
    if (!content || toRows(content.items).length === 0) return;
    let { clientX: x, clientY: y } = e;
    if (e.type !== "contextmenu" || (x === 0 && y === 0)) {
      // Opened from a button or the keyboard: hang below the element.
      const r = e.currentTarget.getBoundingClientRect();
      x = r.left;
      y = r.bottom + 4;
    }
    opened.current = { id: controller.open({ left: x, right: x, top: y }, content), args };
  }, [controller]);
}

/** Drop empty entries and separators that would be first, last or doubled. */
function toRows(entries: MenuEntry[]): Row[] {
  const rows: Row[] = [];
  const seen = new Map<string, number>();
  for (const e of entries) {
    if (!e || (e === "separator" && (rows.length === 0 || !rows[rows.length - 1].action))) continue;
    const name = e === "separator" ? "" : e.label;
    const n = seen.get(name) ?? 0; // labels can occur twice, e.g. categories with the same name
    seen.set(name, n + 1);
    rows.push({ key: `${n}:${name}`, action: e === "separator" ? null : e });
  }
  if (rows.length > 0 && !rows[rows.length - 1].action) rows.pop();
  return rows;
}

// ── Provider ───────────────────────────────────────────────────────────────────

export function ContextMenuProvider({ children }: { children: React.ReactNode }) {
  /** `content` is null once the target is gone and the menu has to close. */
  const [menu, setMenu] = useState<{ id: number; anchor: Anchor; content: MenuContent | null } | null>(null);
  const nextId = useRef(0);
  const openId = useRef<number | null>(null);

  const controller = useMemo<MenuController>(() => ({
    open: (anchor, content) => {
      const id = nextId.current++;
      openId.current = id;
      setMenu({ id, anchor, content });
      return id;
    },
    update: (id, content) => setMenu((m) => (m?.id === id ? { ...m, content } : m)),
    isOpen: (id) => openId.current === id,
  }), []);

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

  const close = useCallback((id: number) => {
    if (openId.current === id) openId.current = null;
    setMenu((m) => (m?.id === id ? null : m));
  }, []);

  return (
    <ContextMenuContext.Provider value={controller}>
      {children}
      {menu && createPortal(
        <Menu key={menu.id} anchor={menu.anchor} content={menu.content} onClosed={() => close(menu.id)} />,
        document.body,
      )}
    </ContextMenuContext.Provider>
  );
}

// ── Menu (root panel + open submenus) ──────────────────────────────────────────

function Menu({ anchor, content, onClosed }: { anchor: Anchor; content: MenuContent | null; onClosed: () => void }) {
  const [submenus, setSubmenus] = useState<Submenu[]>([]);
  /** Key of the highlighted row per level. */
  const [active, setActive] = useState<(string | null)[]>([null]);
  const [closing, setClosing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();

  // While fading out, keep showing what was there instead of the result of the action.
  const [shown, setShown] = useState<MenuContent>(content ?? { items: [] });
  if (content && !closing && content !== shown) setShown(content);

  const levels = useMemo(() => {
    const out: Level[] = [{ rows: toRows(shown.items), anchor }];
    for (const { parentKey, anchor: from } of submenus) {
      const parent = out[out.length - 1].rows.find((r) => r.key === parentKey)?.action;
      if (!parent?.submenu || parent.disabled) break;
      out.push({ rows: toRows(parent.submenu), anchor: from, parentKey });
    }
    return out;
  }, [shown, anchor, submenus]);

  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  const dismiss = useCallback(() => setClosing(true), []);

  const gone = !content;
  useEffect(() => {
    if (gone) dismiss();
  }, [gone, dismiss]);

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => onClosedRef.current(), EXIT_MS);
    return () => clearTimeout(t);
  }, [closing]);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const findAction = useCallback(
    (depth: number, key: string | null) => levels[depth]?.rows.find((r) => r.key === key)?.action ?? null,
    [levels],
  );

  const openSubmenu = useCallback((depth: number, key: string | null, focusFirst: boolean) => {
    const action = findAction(depth, key);
    if (key === null || !action?.submenu || action.disabled) return;
    const row = containerRef.current?.querySelector(`[data-row="${depth}-${CSS.escape(key)}"]`);
    if (!row) return;
    const r = row.getBoundingClientRect();
    const first = focusFirst ? toRows(action.submenu).find((i) => i.action && !i.action.disabled)?.key ?? null : null;
    setSubmenus((s) => [...s.slice(0, depth), { parentKey: key, anchor: { left: r.left, right: r.right, top: r.top - 5 } }]);
    setActive((a) => [...a.slice(0, depth), key, first]);
  }, [findAction]);

  const activate = useCallback((depth: number, key: string | null) => {
    const action = findAction(depth, key);
    if (!action || action.disabled || closing) return;
    if (action.submenu) {
      openSubmenu(depth, key, false);
      return;
    }
    dismiss();
    action.onClick?.();
  }, [findAction, closing, openSubmenu, dismiss]);

  // The hover timer outlives renders, so it has to use the current rows.
  const latest = useRef({ findAction, openSubmenu });
  latest.current = { findAction, openSubmenu };

  const hover = useCallback((depth: number, key: string) => {
    clearTimeout(hoverTimer.current);
    setActive((a) => (a[depth] === key ? a : [...a.slice(0, depth), key, ...a.slice(depth + 1)]));
    if (levels[depth + 1]?.parentKey === key) return;
    hoverTimer.current = setTimeout(() => {
      if (latest.current.findAction(depth, key)?.submenu) latest.current.openSubmenu(depth, key, false);
      else {
        setSubmenus((s) => s.slice(0, depth));
        setActive((a) => a.slice(0, depth + 1));
      }
    }, SUBMENU_DELAY_MS);
  }, [levels]);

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
      while (depth > 0 && !findAction(depth, active[depth] ?? null)) depth--;
      const { rows } = levels[depth];
      const current = active[depth] ?? null;

      const move = (step: 1 | -1) => {
        if (rows.length === 0) return;
        let i = rows.findIndex((r) => r.key === current);
        if (i < 0) i = step === 1 ? -1 : rows.length;
        for (let n = 0; n < rows.length; n++) {
          i = (i + step + rows.length) % rows.length;
          const { action } = rows[i];
          if (action && !action.disabled) break;
        }
        setSubmenus((s) => s.slice(0, depth));
        setActive((a) => [...a.slice(0, depth), rows[i].key]);
      };

      switch (e.key) {
        case "ArrowDown": move(1); break;
        case "ArrowUp": move(-1); break;
        case "ArrowRight": openSubmenu(depth, current, true); break;
        case "ArrowLeft":
          if (depth > 0) {
            setSubmenus((s) => s.slice(0, depth - 1));
            setActive((a) => a.slice(0, depth));
          }
          break;
        case "Enter":
        case " ":
          if (findAction(depth, current)?.submenu) openSubmenu(depth, current, true);
          else activate(depth, current);
          break;
        case "Escape":
        case "Tab": dismiss(); break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [levels, active, closing, findAction, openSubmenu, activate, dismiss]);

  return (
    <div ref={containerRef} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {levels.map((level, depth) => (
        <Panel
          key={`${depth}-${level.parentKey ?? ""}`}
          level={level}
          depth={depth}
          title={depth === 0 ? shown.title : undefined}
          active={active[depth] ?? null}
          openChild={levels[depth + 1]?.parentKey ?? null}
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
  active: string | null;
  openChild: string | null;
  closing: boolean;
  onHover: (depth: number, key: string) => void;
  onActivate: (depth: number, key: string) => void;
}

function Panel({ level, depth, title, active, openChild, closing, onHover, onActivate }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const { anchor, rows } = level;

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
  }, [anchor, depth, rows]);

  const hasIcons = useMemo(() => rows.some((r) => r.action?.icon), [rows]);

  return (
    <div
      ref={ref}
      role="menu"
      className={`ctx-menu${pos ? " open" : ""}${closing ? " closing" : ""}`}
      style={pos ? { left: pos.left, top: pos.top, transformOrigin: pos.origin } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {title && <div className="ctx-menu-title" title={title}>{title}</div>}
      {rows.map(({ key, action }, i) => {
        const style = { "--i": Math.min(i, 12) } as React.CSSProperties;
        if (!action) return <div key={key} role="separator" className="ctx-menu-separator" style={style} />;
        const highlighted = active === key || openChild === key;
        return (
          <button
            key={key}
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-row={`${depth}-${key}`}
            aria-haspopup={action.submenu ? "menu" : undefined}
            aria-expanded={action.submenu ? openChild === key : undefined}
            aria-disabled={action.disabled || undefined}
            className={`ctx-menu-item${highlighted && !action.disabled ? " active" : ""}${action.danger ? " danger" : ""}`}
            style={style}
            title={action.tooltip}
            onMouseEnter={() => onHover(depth, key)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onActivate(depth, key)}
          >
            {hasIcons && <span className="ctx-menu-icon">{action.icon}</span>}
            <span className="ctx-menu-label">{action.label}</span>
            {action.hint && <span className="ctx-menu-hint">{action.hint}</span>}
            {action.submenu && <ChevronRight size={12} className="ctx-menu-chevron" />}
          </button>
        );
      })}
    </div>
  );
}
