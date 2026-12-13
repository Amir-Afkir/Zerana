// Firing frequency in Hz for a fictional four-cylinder engine. Shared by
// the rev counter and the audio mixer. The three gear sets shift separately.
const ratios={hatchback:[31,25,46,63],estate:[26,21,41,60],cab:[28,28,49,66]};
export function engineNote(body,kmh,throttle){
  const [idle,second,third,fourth]=ratios[body]??ratios.hatchback;
  const rpm=kmh<second?kmh*3.1:kmh<third?kmh*1.98:kmh<fourth?kmh*1.42:kmh*1.1;
  return Math.round(idle+rpm+Math.abs(throttle)*10);
}
