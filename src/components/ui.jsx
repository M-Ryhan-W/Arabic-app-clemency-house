import { useEffect, useRef } from "react";
import { Icon } from "@iconify/react";
import { Leapfrog } from "ldrs/react";

/* Shared building blocks. Every screen uses these so that headers, back
   buttons, cards, buttons and dialogs look and behave the same. */

const cx = (...names) => names.filter(Boolean).join(" ");

export function IconButton({ icon, label, tone, spin, className, ...props }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx("ui-icon-btn", tone && `is-${tone}`, className)}
      {...props}
    >
      <Icon icon={icon} className={spin ? "animate-spin" : undefined} aria-hidden="true" />
    </button>
  );
}

export function BackButton({ onClick, close = false }) {
  return (
    <IconButton
      icon={close ? "solar:close-circle-linear" : "solar:alt-arrow-left-linear"}
      label={close ? "Close" : "Back"}
      onClick={onClick}
      className="ui-back"
    />
  );
}

/** Header for any screen that sits above the four main tabs. */
export function ScreenHeader({ onBack, close, title, subtitle, progress, trailing }) {
  return (
    <header className="ui-screen-header">
      <div className="ui-screen-header-row">
        {onBack ? <BackButton onClick={onBack} close={close} /> : <span />}
        <div className="ui-screen-heading">
          {title && <h1>{title}</h1>}
          {subtitle && <p>{subtitle}</p>}
        </div>
        <div className="ui-screen-trailing">{trailing}</div>
      </div>
      {progress != null && <ProgressBar value={progress} label="Lesson progress" />}
    </header>
  );
}

/** Header for the four main tabs. */
export function TabHeader({ title, eyebrow, children }) {
  return (
    <header className="ui-tab-header">
      <div className="min-w-0">
        {eyebrow}
        <h1>{title}</h1>
      </div>
      {children && <div className="ui-tab-actions">{children}</div>}
    </header>
  );
}

/** Full-height screen: fixed header and action bar, scrolling content.
    `pinned` stays in view under the header; `dock` is a panel for record controls. */
export function Screen({ header, pinned, footer, dock, center = false, back = false, contentKey, className, children }) {
  const main = useRef(null);
  useEffect(() => {
    main.current?.scrollTo?.(0, 0);
  }, [contentKey]);
  return (
    <div className={cx("ui-screen", className)}>
      {header}
      {pinned}
      <main ref={main} className={cx("ui-screen-main", center && "is-centered")}>
        <div key={contentKey} className={cx("ui-screen-content", back ? "swipe-in-left" : "swipe-in")}>
          {children}
        </div>
      </main>
      {footer && <footer className="ui-action-bar">{footer}</footer>}
      {dock && <div className="ui-dock"><div className="ui-dock-inner">{dock}</div></div>}
    </div>
  );
}

export function Button({ variant = "primary", size, icon, trailingIcon, loading, block, className, children, disabled, ...props }) {
  return (
    <button
      type="button"
      className={cx("ui-btn", `ui-btn--${variant}`, size && `ui-btn--${size}`, block && "is-block", className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <Leapfrog size="22" speed="2.5" color="currentColor" />
      ) : (
        <>
          {icon && <Icon icon={icon} aria-hidden="true" />}
          <span>{children}</span>
          {trailingIcon && <Icon icon={trailingIcon} aria-hidden="true" />}
        </>
      )}
    </button>
  );
}

export function SectionTitle({ title, children }) {
  return (
    <div className="ui-section-title">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function ProgressBar({ value, tone, label = "Progress" }) {
  const percent = Math.max(0, Math.min(100, Math.round(value || 0)));
  return (
    <div
      className={cx("ui-progress", tone && `is-${tone}`)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Badge({ tone = "primary", icon, children }) {
  return (
    <span className={cx("ui-badge", `is-${tone}`)}>
      {icon && <Icon icon={icon} aria-hidden="true" />}
      {children}
    </span>
  );
}

export function IconTile({ icon, tone = "primary", size, children }) {
  return (
    <span className={cx("ui-icon-tile", `is-${tone}`, size && `is-${size}`)} aria-hidden="true">
      {icon ? <Icon icon={icon} /> : children}
    </span>
  );
}

export function Loading({ label, compact = false }) {
  return (
    <div className={cx("ui-loading", compact && "is-compact")} role="status">
      <Leapfrog size={compact ? "30" : "42"} speed="2.5" color="var(--primary)" />
      {label ? <p>{label}</p> : <span className="sr-only">Loading</span>}
    </div>
  );
}

/** Centred icon + message, used for empty, error and "well done" states. */
export function StatusMessage({ icon, tone = "primary", title, arabic, message, celebrate = false, children }) {
  return (
    <div className="ui-status">
      {celebrate ? (
        <span className="ui-celebrate" aria-hidden="true"><Icon icon="solar:check-circle-bold" /></span>
      ) : (
        icon && <IconTile icon={icon} tone={tone} size="xl" />
      )}
      {arabic && <p className="ui-status-arabic" dir="rtl" lang="ar">{arabic}</p>}
      {title && <h2>{title}</h2>}
      {message && <p>{message}</p>}
      {children}
    </div>
  );
}

/** Modal used for every confirmation, form and notice in the app. */
export function Dialog({ title, message, icon, tone = "primary", onClose, dismissible = true, actions, children }) {
  const panel = useRef(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = dismissible ? onClose : null;
  });
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    const onKeyDown = (event) => {
      if (event.key === "Escape") close.current?.();
      if (event.key !== "Tab" || !panel.current) return;
      const items = panel.current.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled)");
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);
  return (
    <div className="ui-dialog-overlay" onClick={dismissible ? onClose : undefined}>
      <div
        ref={panel}
        className="ui-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        {icon && <IconTile icon={icon} tone={tone} size="lg" />}
        <h2>{title}</h2>
        {message && <p>{message}</p>}
        {children}
        {actions && <div className="ui-dialog-actions">{actions}</div>}
      </div>
    </div>
  );
}

/** One Arabic phrase with its meaning. The same card is used in every lesson type. */
export function PhraseCard({ arabic, english, note, transliteration, size }) {
  return (
    <div className={cx("ui-phrase", size && `is-${size}`)}>
      {arabic && <p className="ui-phrase-ar" dir="rtl" lang="ar">{arabic}</p>}
      {transliteration && <p className="ui-phrase-translit">{transliteration}</p>}
      {english && <p className="ui-phrase-en">{english}</p>}
      {note && <p className="ui-phrase-note">{note}</p>}
    </div>
  );
}

/** Previous · Listen · Next, used by every card carousel. */
export function CarouselActions({ onPrevious, onListen, onNext, nextLabel = "Next" }) {
  return (
    <>
      <IconButton icon="solar:alt-arrow-left-linear" label="Previous" className="is-large" onClick={onPrevious} disabled={!onPrevious} />
      {onListen && <IconButton icon="solar:volume-loud-bold" label="Listen" tone="primary" className="is-large" onClick={onListen} />}
      <Button className="flex-1" trailingIcon="solar:alt-arrow-right-linear" onClick={onNext}>{nextLabel}</Button>
    </>
  );
}

export function AudioPlayer({ playing, progress = 0, time, duration, onToggle, onSeek, trailing }) {
  return (
    <div className="ui-audio" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="ui-audio-toggle" onClick={onToggle} aria-label={playing ? "Pause recording" : "Play recording"}>
        <Icon icon={playing ? "solar:pause-bold" : "solar:play-bold"} aria-hidden="true" />
      </button>
      <input
        type="range"
        min="0"
        max="100"
        step="0.1"
        aria-label="Recording position"
        className="community-audio-slider"
        value={progress}
        onChange={(event) => onSeek(parseFloat(event.target.value))}
      />
      <span className="ui-audio-time">{playing || time !== "0:00" ? time : duration || "0:00"}</span>
      {trailing}
    </div>
  );
}

/** Round record button. `seconds` draws a ring that fills over the time limit. */
export function MicButton({ recording, loading, disabled, seconds, small = false, prompt = false, onClick }) {
  return (
    <span className={cx("ui-mic", small && "is-small", recording && "is-recording", prompt && "is-prompt")}>
      {recording && seconds && (
        <svg viewBox="0 0 96 96" aria-hidden="true">
          <circle cx="48" cy="48" r="44" />
          <circle cx="48" cy="48" r="44" pathLength="100" style={{ animationDuration: `${seconds}s` }} />
        </svg>
      )}
      <button type="button" onClick={onClick} disabled={disabled || loading} aria-label={recording ? "Stop recording" : "Start recording"}>
        {loading ? (
          <Leapfrog size="24" speed="2.5" color="currentColor" />
        ) : (
          <Icon icon={recording ? "solar:stop-bold" : "solar:microphone-3-bold"} aria-hidden="true" />
        )}
      </button>
    </span>
  );
}

export function Segmented({ value, options, onChange, label }) {
  return (
    <div className="ui-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.icon && <Icon icon={option.icon} aria-hidden="true" />}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function StatTile({ icon, tone, value, label, onClick }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} className="ui-card ui-stat" onClick={onClick}>
      <IconTile icon={icon} tone={tone} />
      <span>
        <strong>{value}</strong>
        <small>{label}</small>
      </span>
    </Tag>
  );
}

export function ListRow({ icon, tone, label, onClick }) {
  return (
    <button type="button" className={cx("ui-list-row", tone === "danger" && "is-danger")} onClick={onClick}>
      <IconTile icon={icon} tone={tone} />
      <span>{label}</span>
      {tone !== "danger" && <Icon icon="solar:alt-arrow-right-linear" className="ui-chevron" aria-hidden="true" />}
    </button>
  );
}

const ACTIVITY = {
  read_aloud: { label: "Read aloud", tone: "success" },
  translate: { label: "Translate", tone: "accent" },
};
export function ActivityBadge({ type }) {
  const activity = ACTIVITY[type] || { label: "Daily question", tone: "primary" };
  return <Badge tone={activity.tone}>{activity.label}</Badge>;
}
