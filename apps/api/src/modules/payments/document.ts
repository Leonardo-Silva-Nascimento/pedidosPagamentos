function checkDigits(digits: string, base: number, weightAt: (i: number, len: number) => number): boolean {
  if (/^(\d)\1+$/.test(digits)) return false;
  for (let len = base; len < digits.length; len++) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(digits[i]) * weightAt(i, len);
    const rest = sum % 11;
    if (Number(digits[len]) !== (rest < 2 ? 0 : 11 - rest)) return false;
  }
  return true;
}

/** Valida CPF (11) ou CNPJ (14) numerico pelos digitos verificadores. */
export function isValidDocument(d: string): boolean {
  if (/^\d{11}$/.test(d)) return checkDigits(d, 9, (i, len) => len + 1 - i);
  if (/^\d{14}$/.test(d)) return checkDigits(d, 12, (i, len) => ((len - 1 - i) % 8) + 2);
  return false;
}
