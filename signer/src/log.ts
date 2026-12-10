// One JSON line per event on stdout, which Cloud Run sends to Cloud Logging.
// Nothing secret is ever passed here: no token, no endpoint, no key material.

export type LogFields = Record<string, string | number | boolean | null>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
}

export const stdoutLogger: Logger = {
  info: (event, fields) => {
    write("INFO", event, fields);
  },
  warn: (event, fields) => {
    write("WARNING", event, fields);
  },
};

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
};

function write(severity: string, event: string, fields: LogFields | undefined): void {
  process.stdout.write(`${JSON.stringify({ severity, event, ...fields })}\n`);
}
