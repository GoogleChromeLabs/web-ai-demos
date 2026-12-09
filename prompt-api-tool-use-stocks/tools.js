// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Google LLC

// Tools the model can call, split into two halves:
//
//   1. The implementations below, which do the actual work.
//   2. The declarations exported at the bottom, which describe each tool to
//      the model: its `name`, `description`, and `inputSchema`.
//
// Only the declarations reach the model. `execute()` stays on this side, so
// the split mirrors what actually crosses that boundary.
//
// The stock data comes from a public Google Sheet whose cells call
// `GOOGLEFINANCE()` for a fixed list of large US companies. Google Sheets
// answers queries against a sheet through its Visualization API endpoint,
// which needs no API key and sends CORS headers, so the page can query it
// directly. Quotes can be delayed by up to 20 minutes, which is plenty for a
// demo that needs realistic numbers, not a trading feed.

const SHEET_ID = '1y2nt7D3WB5jxcNELeL5WapBeUivF18SBKjWn70ICLW4';
const SHEET_NAME = 'Quotes';
const QUERY_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq`;

// The sheet's time zone, which is what its trade times are given in.
const TIME_ZONE = 'America/New_York';

// How many symbols one `get_stock_quotes` call looks up at most.
const MAX_SYMBOLS = 10;

// The sheet's columns, by the letters the query language addresses them with.
const COLUMNS = {
  symbol: 'A',
  exchange: 'B',
  name: 'C',
  aliases: 'O',
};

// ─── Querying the sheet ──────────────────────────────────────────────────────

// Strings go into the query language in single quotes, which it has no way to
// escape. Company names and ticker symbols never need a quote character, so
// dropping them keeps a query well-formed whatever the model sends.
function toQueryString(value) {
  return `'${String(value)
    .replace(/['"\\]/g, '')
    .trim()}'`;
}

// `GOOGLEFINANCE()` trade times come back as `Date(2026,11,9,16,0,0)`, with a
// zero-based month like JavaScript's `Date`, in the sheet's time zone.
function toTradeTime(value) {
  const parts = String(value)
    .match(/^Date\((.*)\)$/)?.[1]
    ?.split(',')
    .map(Number);
  if (!parts) {
    return value;
  }
  const [year, month, day, hours = 0, minutes = 0] = parts;
  const pad = (number) => String(number).padStart(2, '0');
  return (
    `${year}-${pad(month + 1)}-${pad(day)} ` +
    `${pad(hours)}:${pad(minutes)} (${TIME_ZONE})`
  );
}

// Runs one query and returns its rows as objects keyed by the column labels.
// Throws with a message the model can pass on when the sheet cannot answer.
async function querySheet(query) {
  const url =
    `${QUERY_URL}?tqx=out:json&sheet=${encodeURIComponent(SHEET_NAME)}` +
    `&tq=${encodeURIComponent(query)}`;

  let response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error('The stock data could not be reached.');
  }
  if (!response.ok) {
    throw new Error(`The stock data responded with ${response.status}.`);
  }

  // The response is JSON wrapped in a JSONP callback:
  // `google.visualization.Query.setResponse({...});`
  const text = await response.text();
  const data = JSON.parse(
    text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1),
  );
  if (data.status === 'error') {
    throw new Error(
      `The stock data query failed: ${data.errors?.[0]?.detailed_message}`,
    );
  }

  const labels = data.table.cols.map((column) => column.label);
  return data.table.rows.map((row) =>
    Object.fromEntries(
      row.c.map((cell, index) => [labels[index], cell?.v ?? null]),
    ),
  );
}

// ─── Implementations ─────────────────────────────────────────────────────────

// Every implementation returns its result as a JavaScript object, and reports
// failures as a returned `{ error, message }` rather than by throwing, so the
// model can tell the user what went wrong instead of the turn dying.

// Turns a company name like "Apple" or "Coca-Cola" into its ticker symbol.
// The model often knows the symbol already, but checking it against the sheet
// means the next call asks for a symbol the sheet actually has.
async function findTickerSymbol({ company }) {
  const term = toQueryString(String(company ?? '').toLowerCase());
  const { symbol, exchange, name, aliases } = COLUMNS;
  const query =
    `select ${symbol}, ${exchange}, ${name} ` +
    `where lower(${name}) contains ${term} ` +
    `or lower(${aliases}) contains ${term} ` +
    `or lower(${symbol}) = ${term}`;

  let rows;
  try {
    rows = await querySheet(query);
  } catch (error) {
    return { error: 'request_failed', message: error.message };
  }

  if (rows.length === 0) {
    return {
      error: 'no_match',
      message:
        `No company in this demo matches "${company}". It only covers a ` +
        'fixed list of large US companies.',
    };
  }
  return { company, matches: rows };
}

// Takes a whole list of symbols, because comparing stocks is the point: one
// symbol per tool call means a round trip through the model for each, and a
// small model tends to lose the thread and answer from the first quote it saw.
// One call, one comparison, and one query against the sheet.
async function getStockQuotes({ symbols, symbol }) {
  // A single `symbol` is accepted as well. The schema asks for an array, but
  // small models regularly send the shape the question had instead.
  const requested = (
    Array.isArray(symbols) ? symbols : [symbols ?? symbol]
  ).filter((entry) => typeof entry === 'string' && entry.trim());
  const wanted = [
    ...new Set(requested.map((entry) => entry.trim().toUpperCase())),
  ].slice(0, MAX_SYMBOLS);

  if (wanted.length === 0) {
    return {
      error: 'invalid_arguments',
      message:
        'Call get_stock_quotes with a "symbols" array of ticker symbols, ' +
        'for example ["AAPL", "MSFT"].',
    };
  }

  const condition = wanted
    .map((entry) => `${COLUMNS.symbol} = ${toQueryString(entry)}`)
    .join(' or ');

  let rows;
  try {
    rows = await querySheet(`select * where ${condition}`);
  } catch (error) {
    return { error: 'request_failed', message: error.message };
  }

  // One unknown symbol should not cost the model the other quotes, so report
  // it next to them.
  const found = new Set(rows.map((row) => row.symbol));
  const unknown = wanted.filter((entry) => !found.has(entry));
  if (rows.length === 0) {
    return {
      error: 'unknown_symbol',
      message:
        `This demo has no data for ${unknown.join(', ')}. Look the company ` +
        'up with find_ticker_symbol first.',
    };
  }

  const result = {};

  // Comparing is arithmetic, and arithmetic is where a small model slips: it
  // will call a drop of 3.15% "up more" than a drop of 0.31%. So the tool
  // ranks, and the model only reports the order it is handed. A numbered list
  // still left the model to read the order out of it, so each ranking is a
  // finished sentence whose wording carries the order. The rankings come
  // before the quotes, so they are what the model reads first.
  if (rows.length > 1) {
    const ranked = (key, format) => {
      const entries = rows
        .filter((row) => typeof row[key] === 'number')
        .toSorted((a, b) => b[key] - a[key])
        .map((row) => `${row.name} (${row.symbol}) ${format(row)}`);
      return entries.length > 2
        ? `${entries.slice(0, -1).join(', ')}, and last ${entries.at(-1)}`
        : entries.join(', then ');
    };
    result.bestToWorstToday =
      'Best performer today first: ' +
      ranked(
        'changePercent',
        (row) => `at ${formatPercent(row.changePercent)}`,
      ) +
      '.';
    result.largestToSmallest =
      'Largest company first: ' +
      ranked(
        'marketCap',
        (row) => `at ${formatLargeAmount(row.marketCap, row.currency)}`,
      ) +
      '.';
  }
  result.quotes = rows.map(toQuote);
  // All rows refresh together, so one trade time stands for the whole result.
  result.asOf = toTradeTime(rows[0].tradeTime);
  if (unknown.length) {
    result.unknownSymbols = unknown;
  }
  return result;
}

// ─── Formatting ──────────────────────────────────────────────────────────────

// The quotes reach the model as readable strings, not raw numbers. Turning
// 121905195979 into "$121.9 billion" is exactly the kind of step a small model
// gets wrong, and once it is wrong in the answer, it reads as fact.

function formatAmount(value, currency, options = {}) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    ...options,
  }).format(value);
}

// "$5.1 trillion" reads better than "$5.1T", and the currency formatter only
// offers the short form, so the scale word is added separately. One decimal
// is enough, and every extra digit is one more the model can garble when it
// copies the amount into its answer.
function formatLargeAmount(value, currency) {
  const symbol = formatAmount(0, currency, {
    maximumFractionDigits: 0,
  }).replace(/[\d\s.,]/g, '');
  const scaled = new Intl.NumberFormat('en-US', {
    notation: 'compact',
    compactDisplay: 'long',
    maximumFractionDigits: 1,
  }).format(value);
  return `${symbol}${scaled}`;
}

function formatPercent(value) {
  return new Intl.NumberFormat('en-US', {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: 2,
  }).format(value / 100);
}

// One quote, reduced to what an answer needs and formatted the way it should
// state it. Every field here is one more number the model can mix up with its
// neighbors when it copies them into its answer, so the day range, volume, and
// previous close stay out, and `summary` hands over a finished sentence.
function toQuote(row) {
  const { currency } = row;
  const price = formatAmount(row.price, currency);
  const change = formatAmount(row.change, currency, {
    signDisplay: 'exceptZero',
  });
  const changePercent = formatPercent(row.changePercent);
  const direction =
    row.change > 0 ? 'up' : row.change < 0 ? 'down' : 'unchanged';
  const marketCap =
    typeof row.marketCap === 'number'
      ? formatLargeAmount(row.marketCap, currency)
      : null;
  return {
    symbol: row.symbol,
    name: row.name,
    // "Down 0.44%", not "down -0.44%": the word carries the sign, and a
    // doubled one gets copied into the answer as it is.
    summary:
      (direction === 'unchanged'
        ? `${row.name} (${row.symbol}) is unchanged today at ${price}`
        : `${row.name} (${row.symbol}) is ${direction} ` +
          `${formatPercent(Math.abs(row.changePercent))} today at ${price}, ` +
          `a change of ${change}`) +
      (marketCap ? `, for a market cap of ${marketCap}.` : '.'),
    price,
    direction,
    change,
    changePercent,
    marketCap,
  };
}

// ─── Declarations ────────────────────────────────────────────────────────────

// This is everything the model is told about the tools. The wording is part of
// the prompt: it is what the model reasons over when deciding which tool to
// call and what to pass it.

export const tools = [
  {
    name: 'find_ticker_symbol',
    description:
      'Find the stock ticker symbol of a company by its name, for example ' +
      '"Apple" returns AAPL. Use this whenever a question names a company ' +
      'rather than a ticker symbol, then pass the symbol to ' +
      'get_stock_quotes. Only covers a fixed list of large US companies.',
    inputSchema: {
      type: 'object',
      properties: {
        company: {
          type: 'string',
          description:
            'The company name to look up, for example "Apple" or "Coca-Cola".',
        },
      },
      required: ['company'],
    },
    execute: findTickerSymbol,
  },
  {
    name: 'get_stock_quotes',
    description:
      "Get today's stock quote for one or more ticker symbols: the current " +
      "price, the change since the previous day's close in currency units " +
      'and in percent, and the market cap, all formatted ready to quote, ' +
      'plus a one-sentence summary per stock. Pass every symbol you want to ' +
      'compare in a single call, up to 10 at a time, rather than calling ' +
      'this once per symbol. With more than one symbol, bestToWorstToday ' +
      'ranks them by their change today and largestToSmallest by market ' +
      'cap. Quotes can be delayed by up to 20 minutes.',
    inputSchema: {
      type: 'object',
      properties: {
        symbols: {
          type: 'array',
          description:
            'The ticker symbols to look up, all of them in this one call, ' +
            'for example ["AAPL", "MSFT"].',
          items: {
            type: 'string',
            description: 'One ticker symbol, for example "AAPL".',
          },
        },
      },
      required: ['symbols'],
    },
    execute: getStockQuotes,
  },
];

// Register the tools for WebMCP, if the browser supports it.
if ('modelContext' in document) {
  for (const tool of tools) {
    await document.modelContext.registerTool(tool);
  }
}
