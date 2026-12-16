import { Eye, EyeOff } from "lucide-react";
import { useId, useState, type ComponentPropsWithRef } from "react";
import styles from "./registration.module.css";

type RegistrationFieldProps = Omit<ComponentPropsWithRef<"input">, "id" | "type"> & {
  label: string;
  hint?: string;
  error?: string;
  feedback?: string;
  confirmed?: boolean;
  secret?: boolean;
};

export function RegistrationField({
  label, hint, error, feedback, confirmed, secret, className, ...input
}: RegistrationFieldProps) {
  const id = useId();
  const message = error || feedback || hint;
  const [revealed, setRevealed] = useState(false);
  return <div className={`pbl-auth-field ${styles.field}${className ? ` ${className}` : ""}`}>
    <label htmlFor={id}>{label}</label>
    <div className="pbl-auth-input-wrap" data-pbl-focus-surface>
      <input
        required
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={message ? `${id}-message` : undefined}
        className="pbl-auth-input"
        type={secret && !revealed ? "password" : "text"}
      />
      {secret && <button
        type="button"
        className="pbl-flat-button pbl-auth-password-toggle"
        aria-label={`${revealed ? "隐藏" : "显示"}${label}`}
        aria-controls={id}
        disabled={input.readOnly || input.disabled}
        onClick={() => setRevealed((value) => !value)}
      >
        {revealed ? <EyeOff size={18} aria-hidden="true"/> : <Eye size={18} aria-hidden="true"/>}
      </button>}
    </div>
    {message && <p
      id={`${id}-message`}
      role={error ? "alert" : feedback ? "status" : undefined}
      className={styles.fieldMessage}
      data-state={error ? "error" : confirmed ? "success" : undefined}
    >{message}</p>}
  </div>;
}
