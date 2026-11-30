import { TextRow } from "./TextRow";
import "./thought.css";

/** The agent's thinking as one row with its first line, opening to the whole text. */
export function Thought({ text }: { text: string }) {
  return <TextRow className="ms-thought" icon="think" name="Thinking" text={text} />;
}
