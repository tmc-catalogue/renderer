import{Effect as t,BlendFunction as r}from"./index-975ae080.js";import{a3 as n}from"./SchematicRenderer-723a1f91.js";class u extends t{constructor(o=2.2){super("GammaCorrectionEffect",a,{blendFunction:r.NORMAL,uniforms:new Map([["gamma",new n(o)]])})}setGamma(o){this.uniforms.get("gamma").value=o}}const a=`
uniform float gamma;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    if (gamma == 0.0) {
        outputColor = inputColor;
        return;
    }
    vec3 color = pow(inputColor.rgb, vec3(1.0 / gamma));
    outputColor = vec4(color, inputColor.a);
}
`;export{u as GammaCorrectionEffect};
