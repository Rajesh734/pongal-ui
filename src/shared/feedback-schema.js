import { z } from 'zod';

const first = (value) => (Array.isArray(value) ? value[0] : value);
const scalar = (value) => {
  const picked = first(value);
  return picked == null ? '' : String(picked);
};
const list = (value) => (value == null || value === '' ? [] : (Array.isArray(value) ? value : [value]).map(String));

export function normalizeFeedbackInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    submissionTiming: scalar(input.submissionTiming),
    name: scalar(input.name),
    email: scalar(input.email),
    registrationStatus: scalar(input.registrationStatus),
    householdPriorities: list(input.householdPriorities),
    adultTicketPrice: scalar(input.adultTicketPrice),
    childTicketPrice: scalar(input.childTicketPrice),
    suggestedVenueName: scalar(input.suggestedVenueName),
    estimatedVenueRentalPrice: scalar(input.estimatedVenueRentalPrice),
    venueNotes: scalar(input.venueNotes),
    suggestionsFeedback: scalar(input.suggestionsFeedback),
  };
}

export function buildFeedbackSchema(feedback, t) {
  const choice = (options, message) => z.string().refine((value) => options.some((option) => option.code === value), message);
  const optionalChoice = (options, message) => z
    .string()
    .refine((value) => value === '' || options.some((option) => option.code === value), message)
    .transform((value) => value || null);
  const optionalText = (max) => z
    .string()
    .trim()
    .max(max, t('Use no more than {max} characters.', { max }))
    .transform((value) => value || null);
  const email = z
    .string()
    .trim()
    .max(feedback.email_max, t('Use no more than {max} characters.', { max: feedback.email_max }))
    .refine((value) => value === '' || z.regexes.email.test(value), t('Enter a valid email address.'))
    .transform((value) => value ? value.toLowerCase() : null);
  const rentalPrice = z
    .string()
    .trim()
    .refine((value) => value === '' || /^\d{1,10}(?:\.\d{1,2})?$/.test(value), t('Enter a valid venue rental amount.'))
    .transform((value) => value === '' ? null : Number(value));

  return z.object({
    submissionTiming: choice(feedback.submission_timing, t('Select when you are submitting feedback.')),
    name: optionalText(feedback.name_max),
    email,
    registrationStatus: optionalChoice(feedback.registration_status, t('Choose a valid registration status.')),
    householdPriorities: z.array(z.string()).refine(
      (values) => new Set(values).size === values.length && values.every((value) => feedback.household_priorities.some((option) => option.code === value)),
      t('Choose valid household priorities.'),
    ),
    adultTicketPrice: optionalChoice(feedback.adult_ticket_prices, t('Choose a valid adult ticket price preference.')),
    childTicketPrice: optionalChoice(feedback.child_ticket_prices, t('Choose a valid child ticket price preference.')),
    suggestedVenueName: optionalText(feedback.venue_name_max),
    estimatedVenueRentalPrice: rentalPrice,
    venueNotes: optionalText(feedback.venue_notes_max),
    suggestionsFeedback: z
      .string()
      .trim()
      .min(1, t('Enter your suggestions and feedback.'))
      .max(feedback.suggestions_max, t('Use no more than {max} characters.', { max: feedback.suggestions_max })),
  });
}

export function validateFeedback(schema, raw) {
  const result = schema.safeParse(normalizeFeedbackInput(raw));
  if (result.success) return { ok: true, data: result.data };
  const errors = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0]);
    if (!(key in errors)) errors[key] = issue.message;
  }
  return { ok: false, errors };
}
