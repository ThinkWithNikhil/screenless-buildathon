export const calculatorDescription =
  "Compute a numeric expression with decimal numbers, parentheses, +, -, *, /, ^ (power), and postfix % (divide by 100). Use 200 * (1 + 15%) for a 15% increase. Omit units, grouping commas and currency symbols. Up to 15 significant digits.";

// Keep decimal inputs and divisions exact until a power or the final result.
// Bounding both parts avoids unbounded integer work and silent underflow.
type Fraction = { n: bigint; d: bigint };
const rangeError = "The result is outside the supported number range.";

function fraction(n: bigint, d = BigInt(1)): Fraction {
  if (!d) throw new Error("Cannot divide by zero.");
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  n /= a;
  d /= a;
  if (!Number.isFinite(Number(d)) || Math.abs(Number(n) / Number(d)) > Number.MAX_SAFE_INTEGER) {
    throw new Error(rangeError);
  }
  return { n, d };
}

function decimal(token: string): Fraction {
  const [mantissa, exponent = "0"] = token.split(/[eE]/);
  const [whole, digits = ""] = mantissa.split(".");
  const shift = Number(exponent) - digits.length;
  if (Math.abs(shift) > 308) throw new Error(rangeError);
  const scale = BigInt("1" + "0".repeat(Math.abs(shift)));
  const n = BigInt(whole + digits);
  return shift > 0 ? fraction(n * scale) : fraction(n, scale);
}

function numeric(value: Fraction) {
  return Number(value.n) / Number(value.d);
}

// A bounded arithmetic grammar, never JavaScript. Unknown characters are tokens
// too, so a malformed expression cannot be silently reduced to a different one.
export function calculate(expression: string): { result: number } | { error: string } {
  if (!expression.trim() || expression.length > 512) {
    return { error: "Provide an expression of 1 to 512 characters." };
  }
  const tokens = expression.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\S/g) ?? [];
  let index = 0;

  function take(token: string) {
    if (tokens[index] !== token) return false;
    index++;
    return true;
  }

  function atom(): Fraction {
    if (take("(")) {
      const value = sum();
      if (!take(")")) throw new Error("Missing closing parenthesis.");
      return value;
    }
    const token = tokens[index++];
    if (!token || !/^\.?\d/.test(token)) throw new Error("Expected a number or parenthesis.");
    return decimal(token);
  }

  // Exponentiation associates right to left and binds more tightly than negation.
  function factor(): Fraction {
    if (take("-")) {
      const { n, d } = factor();
      return { n: -n, d };
    }
    if (take("+")) return factor();
    let value = atom();
    if (take("%")) value = fraction(value.n, value.d * BigInt(100));
    if (take("^")) {
      const result = numeric(value) ** numeric(factor());
      if (!Number.isFinite(result) || (result === 0 && value.n)) throw new Error(rangeError);
      return decimal(String(result));
    }
    return value;
  }

  function product() {
    let value = factor();
    while (true) {
      const divide = take("/");
      if (!divide && !take("*")) return value;
      const { n, d } = factor();
      value = divide ? fraction(value.n * d, value.d * n) : fraction(value.n * n, value.d * d);
    }
  }

  function sum() {
    let value = product();
    while (true) {
      const subtract = take("-");
      if (!subtract && !take("+")) return value;
      const { n, d } = product();
      value = fraction(value.n * d + (subtract ? -n : n) * value.d, value.d * d);
    }
  }

  try {
    const value = numeric(sum());
    if (index !== tokens.length) return { error: "Unexpected token in expression." };
    return { result: Number.isInteger(value) ? value : Number(value.toPrecision(15)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid expression." };
  }
}
