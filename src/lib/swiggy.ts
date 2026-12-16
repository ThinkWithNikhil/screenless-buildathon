// These are public navigation targets, independent of accounts and MCP.
// Build the destination locally and make no requests until a user follows it.
const foodSearch = "https://www.swiggy.com/search";
export const instamartUrl = "https://www.swiggy.com/instamart";

export function swiggySearch(term?: string): string | undefined {
  if (term === undefined) return foodSearch;
  const dish = term.trim();
  if (!dish || dish.length > 160 || /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(term)) return;
  // Reject URLs and contact details, including those embedded in longer suggestions.
  if (/(?:[a-z][a-z\d+.-]*:|\/\/|www\.|@|(?:\d[\s()-]*){10})/i.test(dish)) return;
  return foodSearch + "?query=" + encodeURIComponent(dish);
}

export function swiggyService(name: string) {
  switch (name.trim().toLowerCase().replace(/[ _-]/g, "")) {
    case "swiggy": case "swiggyfood": return "food";
    case "instamart": case "swiggyinstamart": return "grocery";
  }
}

export function isSwiggyName(name: string) {
  return swiggyService(name) !== undefined;
}
