import { LOCAL_HOST } from "@meatspace/shared";

/** The machine a space runs on, by name: `local` is Meatspace's own. */
export const machineOf = (space: { host?: string }) => space.host ?? LOCAL_HOST;

/**
 * A short code for each machine, no two alike: its first letter, or, when others start with it too, that letter with
 * the first later one (or digit) that none of them has there, else any that's still free.
 */
export function machineCodes(names: Iterable<string>): Map<string, string> {
  // Sorted, so a machine's code doesn't depend on the order its spaces come in.
  const all = [...new Set(names)].sort();
  const codes = new Map<string, string>();
  const taken = new Set<string>();
  for (const name of all) {
    const first = name.charAt(0).toUpperCase();
    const alike = all.filter((n) => n !== name && n.charAt(0).toUpperCase() === first);
    let code = first;
    if (alike.length) {
      let k = 1;
      while (k < name.length - 1 && alike.some((n) => n.charAt(k) === name.charAt(k))) k++;
      const second = [name.charAt(k), ...name.slice(1), ..."123456789"].find(
        (c) => /[a-z0-9]/i.test(c) && !taken.has(first + c),
      );
      code = first + (second ?? "");
    }
    taken.add(code);
    codes.set(name, code);
  }
  return codes;
}
