/* Sends every J Bowman Music lead from the website into Arc Haus Agency's
 * GoHighLevel sub-account.
 *
 * Netlify runs a function with this exact name each time a form submission is
 * accepted (spam is filtered out first), so no change to the page is needed:
 * the "enquiry" form keeps posting to Netlify Forms, which keeps its own copy
 * and its email notification. This function is the second copy, into the CRM.
 *
 * The lead belongs to J Bowman Music, so the contact is tagged as his and his
 * owner and source travel with it; Arc Haus can filter, export or hand his
 * contacts over without touching anyone else's.
 *
 * Settings, in Netlify → Project configuration → Environment variables:
 *   GHL_TOKEN        REQUIRED. A Private Integration token from the GoHighLevel
 *                    sub-account (Settings → Private Integrations), with the
 *                    contacts.write scope. Mark it secret.
 *   GHL_LOCATION_ID  REQUIRED. That sub-account's Location ID
 *                    (Settings → Business Profile).
 *   GHL_FIELD_BUDGET, GHL_FIELD_LEAD_OWNER, GHL_FIELD_LEAD_SOURCE
 *                    OPTIONAL. The id or key of a custom contact field for each,
 *                    if Arc Haus wants them as fields as well as tags.
 *
 * Until GHL_TOKEN and GHL_LOCATION_ID are set the function does nothing, so
 * merging this before the token exists is safe.
 */

const API = 'https://services.leadconnectorhq.com';
const OWNER = 'J Bowman Music';

const slug = (s) => String(s || '').toLowerCase().replace(/[–—]/g, '-').replace(/[^a-z0-9+-]+/g, '-').replace(/^-+|-+$/g, '');

async function ghl(path, body) {
  const r = await fetch(API + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + process.env.GHL_TOKEN,
      Version: '2021-07-28',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`GoHighLevel ${path} answered ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/* Pure: turn a Netlify submission into what GoHighLevel receives.
 * Exported so it can be checked without calling the API. */
function toLead(d, siteUrl, submittedAt) {
  const name = String(d.name || '').trim();
  const [firstName, ...rest] = name.split(/\s+/);
  const owner = d.lead_owner || OWNER;

  const tags = ['J Bowman Music', 'jbowman-website-lead'];
  if (d.budget) tags.push('jbowman-budget-' + slug(d.budget));
  if (d.enquiryType) tags.push('jbowman-enquiry-' + slug(d.enquiryType));
  if (d.updates === 'yes') tags.push('jbowman-updates-optin');

  const customFields = [];
  const field = (env, value) => {
    const ref = process.env[env];
    if (ref && value) customFields.push({ [/^[A-Za-z0-9]{15,}$/.test(ref) ? 'id' : 'key']: ref, fieldValue: value });
  };
  field('GHL_FIELD_BUDGET', d.budget);
  field('GHL_FIELD_LEAD_OWNER', owner);
  field('GHL_FIELD_LEAD_SOURCE', d.lead_source);

  const contact = {
    locationId: process.env.GHL_LOCATION_ID,
    email: String(d.email || '').trim(),
    name: name || undefined,
    firstName: firstName || undefined,
    lastName: rest.join(' ') || undefined,
    companyName: d.company || undefined,
    source: 'J Bowman Music website',
  };
  if (customFields.length) contact.customFields = customFields;

  const note = [
    'Website enquiry for J BOWMAN',
    '',
    'Lead owner: ' + owner + ' (this contact is J Bowman Music’s data, held by ' + (d.lead_managed_by || 'Arc Haus Agency') + ')',
    'Type of enquiry: ' + (d.enquiryType || '—'),
    'Budget: ' + (d.budget || '—'),
    'Company: ' + (d.company || '—'),
    'Updates opt-in: ' + (d.updates === 'yes' ? 'yes' : 'no'),
    'Source: ' + (d.lead_source || siteUrl || '—') + (d.lead_source_detail ? ' (' + d.lead_source_detail + ')' : ''),
    'Submitted: ' + (submittedAt || new Date().toISOString()),
    '',
    'Project:',
    d.project || '—',
  ].join('\n');

  return { contact, tags, note };
}

exports.toLead = toLead;

exports.handler = async (event) => {
  let payload;
  try { payload = JSON.parse(event.body).payload; } catch (e) { return { statusCode: 400, body: 'Bad payload' }; }
  if (!payload || payload.form_name !== 'enquiry') return { statusCode: 200, body: 'Not a lead form' };

  if (!process.env.GHL_TOKEN || !process.env.GHL_LOCATION_ID) {
    console.log('GoHighLevel not configured (GHL_TOKEN / GHL_LOCATION_ID); lead kept in Netlify Forms only.');
    return { statusCode: 200, body: 'Skipped' };
  }

  const d = payload.data || {};
  if (!d.email) return { statusCode: 200, body: 'No email' };

  const { contact, tags, note } = toLead(d, payload.site_url, payload.created_at);
  try {
    /* Upsert matches an existing contact by email instead of duplicating it.
     * Tags go on separately: on an existing contact, tags sent to upsert would
     * replace every tag Arc Haus has already given them. */
    const res = await ghl('/contacts/upsert', contact);
    const id = res.contact && res.contact.id;
    if (!id) throw new Error('GoHighLevel returned no contact id');
    await ghl(`/contacts/${id}/tags`, { tags });
    await ghl(`/contacts/${id}/notes`, { body: note });
    console.log(`Lead ${res.new ? 'created' : 'updated'} in GoHighLevel: ${id}`);
    return { statusCode: 200, body: 'OK' };
  } catch (err) {
    /* The submission is already safe in Netlify Forms and the email
     * notification; this only logs so the failure shows in the function log. */
    console.error(err.message);
    return { statusCode: 502, body: 'GoHighLevel sync failed' };
  }
};
