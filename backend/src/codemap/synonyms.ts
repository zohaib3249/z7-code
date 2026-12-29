// Other words for the same thing, as people say it and as code is called. Who looks for "stop an order" doesn't know that it is
// called cancelOrder. Within a line every word stands for the others; a word may be in more than one.

const LINES = `
log in|login|signin|sign in|log on|logon|authenticate|authentication|auth
log out|logout|signout|sign out|log off|revoke
sign up|signup|register|registration|create account|join|onboard|onboarding
password|passwd|pwd|passcode|credential
forgot password|reset password|password reset|recover|recovery
permission|allowed|access|authorize|authorization|role|policy|guard|can|rbac|acl|privilege
token|jwt|bearer|session|refresh
user|account|member|profile|person|people
customer|buyer|client|shopper|consumer
vendor|seller|merchant|supplier|shop owner
admin|administrator|superuser|staff|backoffice|back office
two factor|2fa|mfa|otp|totp|verification code|one time code
verify|verification|confirm|confirmation|validate|check
order|purchase|buy|booking
cart|basket|bag
checkout|pay|payment|charge|billing
refund|money back|send money back|reimburse|reimbursement|chargeback|return
payout|withdraw|withdrawal|settlement|disburse|transfer|pay out
invoice|bill|receipt
price|cost|amount|fee|rate|pricing|total
postage|shipping|shipment|delivery|deliver|ship|freight|courier|carrier|dispatch|fulfillment|fulfilment
discount|coupon|voucher|promo|promo code|promotion|deal|offer|sale
tax|vat|gst|duty
subscription|plan|membership|recurring|renew|renewal
stock|inventory|quantity|availability|warehouse
product|item|article|goods|sku|listing|catalog|catalogue
category|collection|department|taxonomy|group
wishlist|favorite|favourite|saved items|bookmark|star
review|rating|feedback|comment|testimonial
cancel|stop|abort|void|revoke|terminate|undo
delete|remove|destroy|drop|erase|discard|trash|purge|clean up|cleanup
create|add|new|insert|make|build|generate|store
update|edit|change|modify|patch|save|set|alter
get|fetch|load|read|retrieve|find|query|list|pull
show|display|render|view|present
hide|collapse|close|dismiss
search|find|lookup|look up|filter|query|autocomplete|suggest|typeahead
sort|order by|ordering|rank|arrange
page|pagination|paginate|paginator|paging|infinite scroll|load more|cursor
upload|attach|attachment|import|file
download|export|csv|excel|spreadsheet|save as
picture|image|photo|avatar|thumbnail|media|logo|icon
video|clip|movie|media|stream
document|doc|pdf|file
send|dispatch|emit|publish|deliver|push|notify
email|mail|smtp|newsletter|inbox
sms|text message|twilio
message|chat|conversation|messaging|thread|dm
notification|notify|alert|push|toast|reminder
popup|pop up|modal|dialog|overlay|drawer|sheet|lightbox
button|cta|btn
menu|navigation|nav|navbar|sidebar|header|tabs
form|input|field|textbox
dropdown|drop down|select|combobox|picker|option
table|grid|datatable|list|rows
chart|graph|plot|visualization|analytics
dashboard|overview|summary|home|stats|statistics|metrics|kpi
report|reporting|analytics|insight|statement
loading|spinner|skeleton|loader|progress|placeholder
error|exception|failure|fail|crash|problem|bug
retry|again|backoff|reattempt
log|logger|logging|audit|history|trace|activity
settings|preference|preferences|config|configuration|option|options|env|environment
theme|dark mode|light mode|color scheme|appearance|style
language|locale|translation|translate|i18n|intl|localization
currency|money|exchange rate|fx
date|time|datetime|timestamp|clock|calendar|schedule
timezone|time zone|utc|tz
cron|scheduled|schedule|periodic|job|task|worker|background|queue|celery|beat
queue|broker|kafka|rabbitmq|sqs|pubsub|topic|event
cache|redis|memo|memoize|memcached|ttl
rate limit|throttle|throttling|limiter|quota|too many requests
debounce|throttle|delay|wait
lock|mutex|semaphore|concurrency|race condition|atomic
database|db|sql|postgres|mysql|sqlite|orm|repository|dao
migration|migrate|schema|alembic
transaction|commit|rollback|atomic
seed|fixture|sample data|demo data|mock|fake|factory
api|endpoint|route|controller|handler|view|url
request|call|http|fetch|axios
webhook|callback|hook|listener|subscriber
websocket|socket|realtime|real time|live|sse|stream
middleware|interceptor|filter|pipeline
encrypt|encryption|cipher|crypto|decrypt|hash|sign
secret|key|credential|vault|kms
captcha|recaptcha|bot|turnstile|human check
spam|abuse|fraud|risk|suspicious
block|ban|suspend|disable|deactivate|freeze|lock
enable|activate|turn on|switch on|toggle
approve|accept|moderate|moderation|review
reject|decline|deny|refuse
archive|soft delete|deleted|restore
address|location|postal|zip|zipcode|postcode|city|country|geo|place
map|geolocation|coordinates|latitude|longitude|distance|nearby
phone|mobile|telephone|number
name|title|label|heading|caption
parse|decode|deserialize|unmarshal|read
format|stringify|serialize|encode|marshal|pretty
convert|transform|map|cast|normalize|normalise
calculate|compute|calc|sum|total|count
compare|diff|difference|equal
merge|combine|join|concat|concatenate
split|chunk|batch|partition|divide
copy|clone|duplicate|fork
move|drag|drop|reorder|dnd
scroll|swipe|gesture
shortcut|hotkey|keyboard|keybinding
state|store|redux|zustand|context|provider
model|entity|table|schema|dto|record
interface|contract|protocol|type
test|spec|unit test|e2e|assert
deploy|deployment|release|ship|rollout|publish
start|boot|bootstrap|init|initialize|launch|setup|main
stop|shutdown|teardown|exit|kill|dispose
health|healthcheck|ping|status|alive|readiness|liveness
status|state|stage|phase|step
support|help|ticket|helpdesk|case|complaint
dispute|claim|conflict|appeal|case
team|organization|organisation|company|tenant|workspace|group
invite|invitation|referral|refer
follow|subscribe|watch
share|social|link|referral
article|blog|post|news|content|cms
banner|ad|advert|advertisement|campaign|marketing|sponsored
tag|label|badge|chip
recommend|recommendation|suggest|related|similar|personalize
ai|llm|gpt|openai|claude|model|prompt|completion|assistant|agent|chatbot
embedding|vector|semantic|similarity
scrape|crawl|crawler|spider|extract
sync|synchronize|refresh|replicate|reconcile
backup|snapshot|dump|restore
expire|expiry|expiration|ttl|timeout|deadline
unique|distinct|dedupe|deduplicate|duplicate
random|uuid|nanoid|shuffle
print|label|barcode|qr|qrcode
privacy|gdpr|consent|cookie|data request
legal|terms|policy|agreement
kyc|identity|verification|onboarding
stripe|payment|paypal|gateway|card
`;

/** Of the word only what stays when it is bent: "refunding", "refunds" → "refund". */
export function stem(word: string): string {
  if (word.length <= 3) return word;
  const cut = word.replace(/(?:ies|ied)$/, "y").replace(/(?:ations?|ings?|ed|ers?|ors?|ments?|es|s|e|y)$/, "");
  const base = cut.length >= 3 ? cut : word;
  return /([^aeiouls])\1$/.test(base) ? base.slice(0, -1) : base;
}

const GROUPS = LINES.trim().split("\n").map((l) => l.split("|").map((w) => w.split(" ").map(stem)));
const BY_FIRST = new Map<string, { group: string[][]; words: string[] }[]>();
for (const group of GROUPS) for (const words of group) BY_FIRST.set(words[0]!, [...(BY_FIRST.get(words[0]!) ?? []), { group, words }]);
/** Each group in its own words, for the search by meaning. */
const SAID = new Map(GROUPS.map((g, i) => [g, LINES.trim().split("\n")[i]!.replaceAll("|", " ")]));

export interface Idea {
  /** Said by who looks for it. */
  own: string[];
  /** …when it takes several words: only all of them together say it. "log" alone is not "log in". */
  whole: string[];
  /** Other words for it. */
  also: string[];
  /** All of them in full. */
  text: string;
}
/** What is looked for, idea by idea: "stop an order" → stop (cancel, abort …), order (purchase …). */
export function ideasOf(words: readonly string[]): Idea[] {
  const stems = words.map(stem);
  const out: Idea[] = [];
  for (let i = 0; i < stems.length; ) {
    const all = (BY_FIRST.get(stems[i]!) ?? []).filter((c) => c.words.every((w, k) => stems[i + k] === w));
    const most = Math.max(1, ...all.map((c) => c.words.length));
    const hit = all.filter((c) => c.words.length === most);
    const whole = most > 1 ? stems.slice(i, i + most) : [];
    // "log in" is also written as one word.
    const own = most > 1 ? [whole.join(""), stem(words.slice(i, i + most).join(""))] : [stems[i]!];
    out.push({ own, whole, also: [...new Set(hit.flatMap((c) => c.group.flatMap((g) => (g.length > 1 ? [g.join("")] : g))))].filter((w) => !own.includes(w)), text: hit.map((c) => SAID.get(c.group)!).join(" ") });
    i += most;
  }
  return out;
}
