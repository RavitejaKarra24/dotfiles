export const OUTPUT_LIMITS =
  "Output is limited to 50KB or 2000 lines; complete truncated output is saved to a temporary file.";

export const SEARCH_GUIDELINES = [
  "Use search for current web information, discovery, or sources beyond the local workspace.",
  "Use includeDomains for domain or path filtering instead of site: query operators.",
  "Use category: news for news searches. Image search is not supported.",
  "Company and people categories do not support publication-date filters; people also does not support excludeDomains.",
  "Use scrape for one known URL or get_contents for several known URLs when you need page text.",
  "For multiple pages on a website, discover URLs with search and includeDomains, then read them with get_contents. This is not exhaustive crawling.",
];

export const CONTENTS_GUIDELINES = [
  "Use scrape to read one known URL, or get_contents for a focused batch of known URLs.",
  "Prefer Exa Contents over raw HTTP for readable web page text; use browser automation for interactive or JavaScript-dependent pages.",
  "Use maxAgeHours: 0 when freshly fetched page content is necessary; omit it for default caching.",
  "Keep result counts and URL batches focused because Exa requests consume credits.",
];
