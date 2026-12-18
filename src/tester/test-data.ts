/*
 * Round 9 (Lucky: "test data sets per field type"): the values a careful tester types into each kind
 * of field: good ones (that must be accepted, including unusual but real ones) and wrong ones (that
 * must be refused). Used by the form-format tasks and the pairwise combinations.
 */

export type DataField = "name" | "email" | "phone" | "message" | "number" | "date" | "url" | "password" | "postcode";

export interface DataValue {
  value: string;
  /** What the value is, in plain words, for the task title. */
  says: string;
}

export interface FieldData {
  /** Values that must be accepted. The first is the plain one. */
  good: DataValue[];
  /** Values that must be refused, with a message. */
  bad: DataValue[];
}

export const TEST_DATA: Record<DataField, FieldData> = {
  name: {
    good: [
      { value: "Asha Verma", says: "a plain name" },
      { value: "José O'Brien-Müller", says: "a name with an accent, an apostrophe and a hyphen" },
      { value: "李雷", says: "a name in Chinese characters" },
    ],
    bad: [
      { value: "A", says: "one letter" },
      { value: "12345", says: "only numbers" },
    ],
  },
  email: {
    good: [
      { value: "forms-test@example.com", says: "a plain address" },
      { value: "first.last+test@example.co.in", says: "an address with a plus sign and a two-part ending" },
    ],
    bad: [
      { value: "name@", says: "no domain" },
      { value: "name.example.com", says: "no @" },
      { value: "name@example", says: "no ending (.com)" },
      { value: "name @example.com", says: "a space" },
      { value: "name@@example.com", says: "two @ signs" },
    ],
  },
  phone: {
    good: [
      { value: "+91 98765 43210", says: "an Indian mobile with the country code" },
      { value: "098765 43210", says: "a number starting with 0" },
    ],
    bad: [
      { value: "abcdefghij", says: "letters" },
      { value: "12345", says: "too short" },
      { value: "+91 98765 43210 98765 43210", says: "too long" },
    ],
  },
  message: {
    good: [
      { value: "Hello, I would like to know more about your services. (GLV test)", says: "a plain message" },
      { value: "Price < ₹5,000 & \"urgent\" — 😀 (GLV test)", says: "symbols, quotes, a rupee sign and an emoji" },
    ],
    bad: [
      { value: "a", says: "one letter" },
      { value: "     ", says: "only spaces" },
    ],
  },
  number: {
    good: [
      { value: "1", says: "one" },
      { value: "0", says: "zero" },
    ],
    bad: [
      { value: "-1", says: "a negative number" },
      { value: "abc", says: "letters" },
      { value: "1e309", says: "a number too big for the computer" },
    ],
  },
  date: {
    good: [
      { value: "29/02/2028", says: "a leap day" },
      { value: "31/12/2026", says: "the last day of the year" },
    ],
    bad: [
      { value: "31/02/2026", says: "31 February" },
      { value: "2026-13-01", says: "month 13" },
    ],
  },
  url: {
    good: [{ value: "https://example.com/page?x=1", says: "a full address" }],
    bad: [
      { value: "not a url", says: "plain words" },
      { value: "javascript:alert(1)", says: "a script address" },
    ],
  },
  password: {
    good: [{ value: "Glv-Test-2026!x", says: "a strong password" }],
    bad: [
      { value: "123", says: "three digits" },
      { value: "password", says: "the word password" },
    ],
  },
  postcode: {
    good: [{ value: "110001", says: "a 6-digit PIN code" }],
    bad: [
      { value: "ABCDE", says: "letters" },
      { value: "1100", says: "too short" },
    ],
  },
};

/** The wrong values of a field, at most max. Pure. */
export function badValues(field: DataField, max = 9): DataValue[] {
  return TEST_DATA[field].bad.slice(0, max);
}
