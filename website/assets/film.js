// Starts the introduction film on the homepage in place, with the browser's own controls.
// Without JavaScript the button stays a link to the MP4.
const film = document.querySelector('.film');
const video = film?.querySelector('video');
const play = film?.querySelector('.film-play');

if (video && play) {
  play.addEventListener('click', (event) => {
    event.preventDefault();
    film.classList.add('is-playing');
    video.controls = true;
    video.play();
  });
}
