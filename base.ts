// A ticket can ask to be built on a branch other than the repo's base branch: work that belongs on a feature branch.

/**
 * The branch a ticket names as its base, or undefined when it names none.
 * The plain form is a line "Base branch: feat/edit-qty". "Base your work on the branch `feat/edit-qty`" is read too.
 */
export function namedBase(body: string): string | undefined {
  const name = '`?([A-Za-z0-9][\\w./-]*)`?'
  const found =
    new RegExp(`^[ \\t>*-]*\\**base branch\\**[ \\t]*[:=][ \\t]*\\**[ \\t]*${name}`, 'im').exec(body) ??
    new RegExp(`\\bbase (?:your|this|the) work on (?:the )?(?:branch )?\`([A-Za-z0-9][\\w./-]*)\``, 'i').exec(body)
  const branch = found?.[1]?.replace(/[.,;]+$/, '')
  return branch && !branch.includes('..') ? branch : undefined
}
