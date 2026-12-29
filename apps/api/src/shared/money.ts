/** 1201 -> "12.01" (formato exigido pelo provedor). */
export function centsToDecimal(cents: number): string {
  const s = String(cents).padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** "12.01", "12.1" ou "12" -> centavos, sem passar por ponto flutuante. null se invalido. */
export function decimalToCents(value: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
