import type * as acp from "@agentclientprotocol/sdk";
import { expect, test } from "vitest";
import { effortOf, modelOf } from "./agents";

const select = (id: string, currentValue: string, values: string[]) =>
  ({
    id,
    name: id,
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value.toUpperCase() })),
  }) as acp.SessionConfigOption;

test("effortOf reads the effort option, apart from the model", () => {
  const options = [select("model", "opus", ["opus"]), select("effort", "high", ["low", "high"])];
  expect(effortOf(options)).toEqual({
    current: "high",
    options: [
      { value: "low", name: "LOW" },
      { value: "high", name: "HIGH" },
    ],
  });
  expect(modelOf(options)?.current).toBe("opus");
});

test("effortOf is absent when the model offers no thinking levels", () => {
  expect(effortOf([select("model", "haiku", ["haiku"])])).toBeUndefined();
  expect(effortOf(undefined)).toBeUndefined();
});
