import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import ConfirmModal from "./components/ConfirmModal";
import ModalOverlay from "./components/ModalOverlay";

// In-app replacements for window.confirm / prompt that can be awaited.

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

export interface PromptField {
  key: string;
  label: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
  multiline?: boolean;
  /** Renders a dropdown instead of a text field. */
  options?: { value: string; label: string }[];
}

export interface PromptOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  fields: PromptField[];
  /** Shown below the fields. */
  note?: string;
}

interface Dialogs {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  /** Resolves with the trimmed values, or null when cancelled. */
  prompt: (o: PromptOptions) => Promise<Record<string, string> | null>;
}

type Current =
  | { kind: "confirm"; options: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: "prompt"; options: PromptOptions; resolve: (v: Record<string, string> | null) => void };

const DialogContext = createContext<Dialogs | null>(null);

export function useDialogs(): Dialogs {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialogs must be used inside <DialogProvider>");
  return ctx;
}

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<Current[]>([]);
  const current = queue[0];

  const done = useCallback(() => setQueue((q) => q.slice(1)), []);
  const dialogs = useMemo<Dialogs>(() => ({
    confirm: (options) => new Promise((resolve) => setQueue((q) => [...q, { kind: "confirm", options, resolve }])),
    prompt: (options) => new Promise((resolve) => setQueue((q) => [...q, { kind: "prompt", options, resolve }])),
  }), []);

  return (
    <DialogContext.Provider value={dialogs}>
      {children}
      {current && (
        <div className="dialog-layer">
          {current.kind === "confirm" ? (
            <ConfirmModal
              {...current.options}
              onConfirm={() => { current.resolve(true); done(); }}
              onCancel={() => { current.resolve(false); done(); }}
            />
          ) : (
            <PromptModal
              options={current.options}
              onSubmit={(v) => { current.resolve(v); done(); }}
              onCancel={() => { current.resolve(null); done(); }}
            />
          )}
        </div>
      )}
    </DialogContext.Provider>
  );
}

function PromptModal({ options, onSubmit, onCancel }: {
  options: PromptOptions;
  onSubmit: (v: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(options.fields.map((f) => [f.key, f.value ?? f.options?.[0]?.value ?? ""])));
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const first = formRef.current?.querySelector<HTMLInputElement>("input, textarea, select");
    first?.focus();
    if (first instanceof HTMLInputElement) first.select();
  }, []);

  const valid = options.fields.every((f) => !f.required || values[f.key].trim());
  const submit = () => {
    if (valid) onSubmit(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])));
  };

  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form
        ref={formRef}
        className="modal confirm-modal"
        onSubmit={(e) => { e.preventDefault(); submit(); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.stopPropagation(); onCancel(); }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
        }}
      >
        <div className="modal-header">
          <span>{options.title}</span>
          <button type="button" className="icon-btn" onClick={onCancel}><X size={14} /></button>
        </div>
        <div className="confirm-modal-body">
          {options.message && <p>{options.message}</p>}
          {options.fields.map((f) => {
            const shared = {
              className: "form-input",
              value: values[f.key],
              onChange: (e: { target: { value: string } }) => setValues((v) => ({ ...v, [f.key]: e.target.value })),
            };
            return (
              <label key={f.key} className="prompt-field">
                <span className="form-label">{f.label}</span>
                {f.options ? (
                  <select {...shared}>
                    {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : f.multiline ? (
                  <textarea {...shared} rows={6} placeholder={f.placeholder} />
                ) : (
                  <input {...shared} placeholder={f.placeholder} spellCheck={false} />
                )}
              </label>
            );
          })}
          {options.note && <p className="prompt-note">{options.note}</p>}
          <div className="confirm-modal-actions">
            <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={!valid}>{options.confirmLabel ?? "OK"}</button>
          </div>
        </div>
      </form>
    </ModalOverlay>
  );
}
