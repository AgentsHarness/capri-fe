export function hasOpenLightbox(root: ParentNode = document): boolean {
  return !!root.querySelector('.gn-lightbox')
}
