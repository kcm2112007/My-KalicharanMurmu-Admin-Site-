export function startTypingAnimation(element, roles) {
  if (!element) return () => {};
  const list = Array.isArray(roles) && roles.length > 0 ? roles : ['Aspiring Developer'];

  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced || list.length === 1) {
    element.textContent = list[0];
    return () => {};
  }

  let roleIndex = 0;
  let charIndex = list[0].length;
  let isDeleting = true;
  let timerId = null;

  element.textContent = list[0];

  const tick = () => {
    const current = list[roleIndex];
    if (isDeleting) {
      charIndex -= 1;
      element.textContent = current.slice(0, charIndex);
      if (charIndex <= 0) {
        isDeleting = false;
        roleIndex = (roleIndex + 1) % list.length;
        timerId = window.setTimeout(tick, 320);
        return;
      }
      timerId = window.setTimeout(tick, 45);
    } else {
      const nextWord = list[roleIndex];
      charIndex += 1;
      element.textContent = nextWord.slice(0, charIndex);
      if (charIndex >= nextWord.length) {
        isDeleting = true;
        timerId = window.setTimeout(tick, 2200);
        return;
      }
      timerId = window.setTimeout(tick, 80);
    }
  };

  timerId = window.setTimeout(tick, 2200);
  return () => {
    if (timerId !== null) window.clearTimeout(timerId);
  };
}
