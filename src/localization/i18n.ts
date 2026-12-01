export function t(message: string, ...values: unknown[]): string {
  return message.replace(/\{(\d+)\}/g, (match, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : match
  );
}
