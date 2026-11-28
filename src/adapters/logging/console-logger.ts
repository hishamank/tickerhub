/**
 * ConsoleLogger — default Logger adapter.
 *
 * Writes namespaced, level-tagged lines to the console. Each instance carries
 * a `name` used as a prefix so output is traceable to its source component,
 * and a minimum level below which lines are dropped.
 */

import type { Logger } from "../../ports/logger.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

const SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface ConsoleLoggerOptions {
  /** Minimum level written. Default: `"info"`. */
  level?: LogLevel;
}

/* eslint-disable no-console -- this adapter is the one place console use is intentional */
export class ConsoleLogger implements Logger {
  private readonly threshold: number;

  constructor(
    private readonly name: string = "tickerhub",
    options: ConsoleLoggerOptions = {},
  ) {
    this.threshold = SEVERITY[options.level ?? "info"];
  }

  private enabled(level: LogLevel): boolean {
    return SEVERITY[level] >= this.threshold;
  }

  private format(level: string, message: string): string {
    return `[${level}] [${this.name}] ${message}`;
  }

  debug(message: string, context?: unknown): void {
    if (!this.enabled("debug")) return;
    console.debug(this.format("DEBUG", message), context ?? "");
  }

  info(message: string, context?: unknown): void {
    if (!this.enabled("info")) return;
    console.info(this.format("INFO", message), context ?? "");
  }

  warn(message: string, context?: unknown): void {
    if (!this.enabled("warn")) return;
    console.warn(this.format("WARN", message), context ?? "");
  }

  error(message: string, context?: unknown): void {
    if (!this.enabled("error")) return;
    console.error(this.format("ERROR", message), context ?? "");
  }
}
/* eslint-enable no-console */

/** Create a named ConsoleLogger. */
export function createConsoleLogger(
  name?: string,
  options?: ConsoleLoggerOptions,
): ConsoleLogger {
  return new ConsoleLogger(name, options);
}
