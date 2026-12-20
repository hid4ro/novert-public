export function hasOldFootnote(text: string) {
  return /(?:[※注][ \t]*|\*)\d/u.test(text.normalize('NFKC'));
}
