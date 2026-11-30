import { type FormEvent, useEffect, useState } from "react";

/** A one-field form that clears itself after a successful submit. */
export function TitleForm({
  label,
  initial = "",
  submit,
}: {
  label: string;
  initial?: string;
  submit: (t: string) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(initial);
  useEffect(() => setTitle(initial), [initial]);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if ((await submit(title)) && !initial) setTitle("");
  };
  return (
    <form onSubmit={onSubmit}>
      <input value={title} aria-label={label} placeholder={label} onChange={(e) => setTitle(e.target.value)} />{" "}
      <button type="submit">{label}</button>
    </form>
  );
}
