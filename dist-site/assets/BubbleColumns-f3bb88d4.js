import{B,V as w,k as S,eG as M,bg as y,a5 as A,o as z,M as C}from"./SchematicRenderer-34cf0fad.js";const F=8192;function U(l,x){if(!l.length)return null;const o=[],v=new Map;for(const e of l){const a=`${e.x},${e.z}`,t=v.get(a);if(t&&t.y+t.height===e.y&&t.downward===e.downward)t.height++;else{const p={...e,height:1};o.push(p),v.set(a,p)}}const m=l.length*3,r=Math.min(m,F),b=new Float32Array(r*4),f=new Float32Array(r*4),i=new B;for(const e of o)i.expandByPoint(new w(e.x-.5,e.y-.5,e.z-.5)),i.expandByPoint(new w(e.x+.5,e.y+e.height-.5,e.z+.5));let g=0,h=o[0].height*3;const u=e=>{const a=Math.sin(e*127.1+311.7)*43758.5453;return a-Math.floor(a)};for(let e=0;e<r;e++){const a=e*m/r;for(;a>=h;)h+=o[++g].height*3;const t=o[g];b.set([t.x,t.y-.4,t.z,t.height-.3],e*4),f.set([u(e*4),u(e*4+1),.08+u(e*4+2)*.06,(t.downward?-1:1)*(.7+u(e*4+3)*.5)],e*4)}const c=new S(1,1),n=new M;n.setIndex(c.index),n.setAttribute("position",c.getAttribute("position")),n.setAttribute("uv",c.getAttribute("uv")),n.setAttribute("aColumn",new y(b,4)),n.setAttribute("aSeed",new y(f,4)),n.instanceCount=r,n.boundingBox=i,n.boundingSphere=i.getBoundingSphere(new A);const s=new z({uniforms:{uTime:{value:0},uBubble:{value:x},uOpacity:{value:1}},vertexShader:`
			attribute vec4 aColumn;
			attribute vec4 aSeed;
			uniform float uTime;
			varying vec2 vUv;
			varying float vFade;
			void main() {
				float travel = fract(aSeed.x + uTime * aSeed.w / aColumn.w);
				float angle = aSeed.y * 6.283185 + uTime * (aSeed.w < 0.0 ? 3.0 : 0.8);
				float radius = 0.1 + aSeed.y * 0.2;
				vec3 center = aColumn.xyz + vec3(cos(angle) * radius, travel * aColumn.w, sin(angle) * radius);
				vec4 view = modelViewMatrix * vec4(center, 1.0);
				float scale = length(modelMatrix[0].xyz);
				view.xy += position.xy * aSeed.z * scale;
				gl_Position = projectionMatrix * view;
				vUv = uv;
				vFade = smoothstep(0.0, 0.04, travel) * smoothstep(0.0, 0.04, 1.0 - travel);
			}`,fragmentShader:`
			uniform sampler2D uBubble;
			uniform float uOpacity;
			varying vec2 vUv;
			varying float vFade;
			void main() {
				vec4 bubble = texture2D(uBubble, vUv);
				if (bubble.a < 0.1) discard;
				gl_FragColor = vec4(bubble.rgb, bubble.a * vFade * uOpacity);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`,transparent:!0,depthWrite:!1}),d=new C(n,s);return d.name="bubble-column-particles",d.onBeforeRender=()=>{s.uniforms.uTime.value=performance.now()/1e3,s.uniforms.uOpacity.value=s.opacity},d}export{F as MAX_BUBBLES,U as buildBubbleMesh};
