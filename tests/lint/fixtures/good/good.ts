/** Example configuration. */
export interface ExampleOptions {
  readonly label: string;
}

/** Returns a greeting. */
export function greet(options: ExampleOptions): string {
  if (options.label === '') {
    return 'anonymous';
  }
  return `hello, ${options.label}`;
}

/** Throws a real error. */
export function fail(): never {
  throw new Error('failure');
}

/** Describes a number. */
export function describe(value: number): string {
  switch (value) {
    case 0:
      return 'zero';
    default:
      return 'other';
  }
}
