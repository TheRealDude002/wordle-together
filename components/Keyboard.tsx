import { IconBackspace } from "./Icons";

const ROWS = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"];

interface Props {
  states: Record<string, string>;
  onKey: (k: string) => void;
  disabled?: boolean;
}

export default function Keyboard({ states, onKey, disabled = false }: Props) {
  const letter = (c: string, mid = false) => (
    <button key={c} className={`key${mid ? " mid" : ""} ${states[c.toLowerCase()] || ""}`} onClick={() => onKey(c)} aria-label={c} disabled={disabled}>
      {c}
    </button>
  );
  return (
    <div className={`keyboard${disabled ? " locked" : ""}`} aria-label="Keyboard">
      <div className="krow">{[...ROWS[0]].map((c) => letter(c))}</div>
      <div className="krow">{[...ROWS[1]].map((c) => letter(c, true))}</div>
      <div className="krow">
        <button className="key wide" onClick={() => onKey("BACK")} aria-label="Backspace" disabled={disabled}>
          <IconBackspace />
        </button>
        {[...ROWS[2]].map((c) => letter(c))}
        <button className="key wide" onClick={() => onKey("ENTER")} disabled={disabled}>
          Enter
        </button>
      </div>
    </div>
  );
}
