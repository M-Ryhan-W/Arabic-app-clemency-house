import { useEffect } from "react";
import { speakArabic, stopSpeaking, useSpeechStatus } from "../speech";
import { Button, IconButton } from "./ui";

/** Says a phrase and shows when it is loading or playing. With children it is a
    text button, otherwise an icon. It goes quiet when it leaves the screen. */
export default function ListenButton({ text, onPress, className = "", children, ...props }) {
  const status = useSpeechStatus(text);
  useEffect(() => () => { if (text) stopSpeaking(text); }, [text]);

  const shared = {
    icon: "solar:volume-loud-bold",
    className: `${className} ${status ? `is-voice-${status}` : ""}`,
    "aria-busy": status === "loading" || undefined,
    onClick: () => { onPress?.(); speakArabic(text); },
    ...props,
  };
  return children
    ? <Button variant="tint" size="sm" {...shared}>{children}</Button>
    : <IconButton label="Listen" tone="primary" {...shared} />;
}
