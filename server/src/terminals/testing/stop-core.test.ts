import { describe, expect, it } from "vitest";
import { holderUnitsOf } from "./stop-core";

const show = (id: string, sock: string) =>
  `Id=${id}.service\nExecStart={ path=/x/herdr-core ; argv[]=/x/herdr-core hold --socket /run/user/1000/herdr-core/${sock} ; ignore_errors=no }\n`;

describe("holderUnitsOf", () => {
  it("picks only the session's holders, never default's or a longer name's", () => {
    const out = [
      show("hc-hold-aa", "default.holder.1.sock"),
      show("hc-hold-bb", "meatspace-e2e-8197.holder.2.sock"),
      show("hc-hold-cc", "meatspace-e2e-81970.holder.3.sock"),
      show("hc-hold-dd", "meatspace-e2e-8197.holder.4.sock"),
    ].join("\n");
    expect(holderUnitsOf(out, "meatspace-e2e-8197")).toEqual(["hc-hold-bb.service", "hc-hold-dd.service"]);
  });
});
