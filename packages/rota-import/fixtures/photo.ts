// SYNTHETIC "photographed rota" renderer. The rota sheet from builder.ts is placed on
// a desk and rendered by Chrome with an in-plane rotation, a perspective tilt, lens
// blur, uneven lighting, a shadow band and sensor-like noise; the benchmark then takes
// a JPEG or PNG screenshot. Everything is generated: no real photo is ever used.
import { renderSheet, type HtmlStyle, type TableSpec } from './builder';

export interface PhotoStyle {
  /** In-plane rotation of the sheet (degrees, clockwise positive). */
  rotate: number;
  /** Perspective tilt about the horizontal and vertical axes (degrees). */
  tiltX: number;
  tiltY: number;
  /** Gaussian blur radius in CSS px (lens softness / slight motion). */
  blur: number;
  /** 0..1 opacity of the noise layer. */
  noise: number;
  /** 0..1 darkness of the corners. */
  vignette: number;
  /** 0..1 strength of a light-to-dark gradient across the frame. */
  gradient: number;
  /** 0..1 darkness of a soft shadow band across the sheet (a phone or hand). */
  shadow: number;
  /** Desk colour. */
  desk: string;
  /** Margin of desk around the sheet (CSS px). */
  margin: number;
  /** Paper tint. */
  paper: string;
  /** Deterministic noise seed. */
  seed: number;
}

export const PHOTO_PRESETS: Record<'flat' | 'mild' | 'moderate' | 'hard', PhotoStyle> = {
  flat: { rotate: 0, tiltX: 0, tiltY: 0, blur: 0, noise: 0, vignette: 0, gradient: 0, shadow: 0, desk: '#ffffff', margin: 0, paper: '#ffffff', seed: 1 },
  mild: { rotate: 2.5, tiltX: 4, tiltY: -3, blur: 0.4, noise: 0.06, vignette: 0.25, gradient: 0.15, shadow: 0, desk: '#5b4636', margin: 60, paper: '#f8f6f0', seed: 2 },
  moderate: { rotate: -5, tiltX: 9, tiltY: 7, blur: 0.7, noise: 0.1, vignette: 0.35, gradient: 0.3, shadow: 0.35, desk: '#3e3a36', margin: 70, paper: '#f4f1e8', seed: 3 },
  hard: { rotate: 8, tiltX: 14, tiltY: -10, blur: 1.0, noise: 0.14, vignette: 0.45, gradient: 0.4, shadow: 0.5, desk: '#2f3b46', margin: 80, paper: '#efebe0', seed: 4 },
};

/** HTML page with the photographed sheet inside #frame (screenshot that element). */
export function renderPhotoHtml(spec: TableSpec, style: HtmlStyle, photo: PhotoStyle, extraCss = '', frame?: { width: number; height: number }): string {
  const { css, html } = renderSheet(spec, style);
  const p = photo;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;background:${p.desk}}
#frame{position:relative;background:${p.desk};overflow:hidden;filter:blur(${p.blur}px);width:100px;height:100px}
#stage{position:absolute;left:0;top:0;perspective:1400px}
#paper{background:${p.paper};box-shadow:0 6px 18px rgba(0,0,0,.45);transform:rotateX(${p.tiltX}deg) rotateY(${p.tiltY}deg) rotate(${p.rotate}deg);transform-origin:50% 50%}
${css}
.ov{position:absolute;inset:0;pointer-events:none}
#vig{background:radial-gradient(ellipse at 50% 45%,rgba(0,0,0,0) 45%,rgba(0,0,0,${p.vignette}) 100%)}
#grad{background:linear-gradient(110deg,rgba(255,255,240,${p.gradient * 0.5}) 0%,rgba(0,0,0,0) 45%,rgba(0,0,0,${p.gradient}) 100%)}
#shadow{background:linear-gradient(100deg,rgba(0,0,0,0) 52%,rgba(0,0,0,${p.shadow}) 60%,rgba(0,0,0,${p.shadow}) 74%,rgba(0,0,0,0) 82%)}
canvas.ov{opacity:${p.noise}}
${extraCss}
</style></head><body><div id="frame"><div id="stage"><div id="paper">${html}</div></div>
<div class="ov" id="vig"></div><div class="ov" id="grad"></div><div class="ov" id="shadow"></div><canvas class="ov" id="noise"></canvas></div>
<script>
(function(){var f=document.getElementById('frame'),c=document.getElementById('noise'),st=document.getElementById('stage'),pa=document.getElementById('paper'),M=${p.margin};
f.style.width='4000px';f.style.height='3000px';
var fr=f.getBoundingClientRect(),r=pa.getBoundingClientRect();
st.style.left=(M-(r.left-fr.left))+'px';st.style.top=(M-(r.top-fr.top))+'px';
var FW=${frame ? frame.width : 0},FH=${frame ? frame.height : 0};
var W=Math.max(Math.ceil(r.width+2*M),FW),H=Math.max(Math.ceil(r.height+2*M),FH);
st.style.left=(parseFloat(st.style.left)+(W-Math.ceil(r.width+2*M))/2)+'px';st.style.top=(parseFloat(st.style.top)+(H-Math.ceil(r.height+2*M))/2)+'px';
f.style.width=W+'px';f.style.height=H+'px';
var w=Math.ceil(f.offsetWidth*devicePixelRatio),h=Math.ceil(f.offsetHeight*devicePixelRatio);c.width=w;c.height=h;
var x=c.getContext('2d'),img=x.createImageData(w,h),s=${p.seed}>>>0||1;
for(var i=0;i<w*h;i++){s^=s<<13;s>>>=0;s^=s>>>17;s^=s<<5;s>>>=0;var v=s&255;img.data[i*4]=v;img.data[i*4+1]=v;img.data[i*4+2]=v;img.data[i*4+3]=255;}
x.putImageData(img,0,0);})();
</script></body></html>`;
}
