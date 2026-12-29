// The page works without this script: every download is listed, and the clips show a still picture.
{
  // The first button downloads for this computer. A phone, or a Mac (whose chip a page cannot tell),
  // goes to the list instead.
  const ua = navigator.userAgent;
  const phone = /Android|iPhone|iPad|Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const os = phone ? null : /Windows/.test(ua) ? 'windows' : /Macintosh/.test(ua) ? 'mac' : /Linux|X11/.test(ua) ? 'linux' : null;
  const get = document.getElementById('get');
  if (os === 'windows' || os === 'linux') {
    const link = document.querySelector(`.files li[data-os="${os}"] a`);
    get.href = link.href;
    get.textContent = link.textContent;
  } else if (os === 'mac') get.textContent = 'Download for Mac';
  if (os) document.querySelector(`details[data-os="${os}"]`).open = true;

  // Clips play while they are on screen, unless paused or the viewer asked for less motion.
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { target: video, isIntersecting } of entries) {
        if (isIntersecting && video.dataset.play === 'yes') video.play().catch(() => {});
        else video.pause();
      }
    },
    { threshold: 0.25 }
  );
  for (const video of document.querySelectorAll('.clip video')) {
    const button = document.createElement('button');
    button.className = 'pause';
    button.type = 'button';
    const set = (play) => {
      video.dataset.play = play ? 'yes' : 'no';
      button.textContent = play ? 'Pause' : 'Play';
      if (play) video.play().catch(() => {});
      else video.pause();
    };
    button.addEventListener('click', () => set(video.dataset.play !== 'yes'));
    video.parentElement.append(button);
    video.dataset.play = calm ? 'no' : 'yes';
    button.textContent = calm ? 'Play' : 'Pause';
    seen.observe(video);
  }
}
