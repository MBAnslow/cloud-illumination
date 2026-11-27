import type { ReactNode } from "react";

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="m-switch"
      onClick={() => onChange(!checked)}
    />
  );
}

export function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="m-row">
      <span className="m-row-label">{label}</span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  track,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  /** Optional CSS background for the track, e.g. a gradient. */
  track?: string;
}) {
  return (
    <label className="m-slider">
      <span className="m-slider-head">
        <span>{label}</span>
        <span className="m-slider-value">{format ? format(value) : value.toFixed(2)}</span>
      </span>
      <input
        className="m-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={track ? ({ "--m-track": track } as React.CSSProperties) : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="m-card">
      {title ? <div className="m-card-title">{title}</div> : null}
      {children}
    </section>
  );
}

export function Segment<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="m-segment">
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          aria-pressed={opt.value === value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="m-row">
      <span className="m-row-label">{label}</span>
      <input
        className="m-color"
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
