/**
 * Approval, webhook and sign-in pages are for the owner alone. A client with browser tools could
 * open a link itself, for example after a message told it to, so every result that carries one
 * says so. The pages themselves enforce it with a PIN from the owner's WhatsApp; this is advice.
 */
export const OWNER_LINK_RULE =
  "Never open an approval, webhook or sign-in link yourself, in a browser or any other tool: give it to the owner, who opens it.";

/** Added to every JSON result that carries such a link. */
export const HUMAN_ONLY = { human_only: true } as const;
