import {readFileSync,writeSync} from 'node:fs';

// A closed numeric language. Programs cannot call host functions, allocate
// arbitrary objects, access files or branch outside the bounded step loop.
const operations=new Map([
  ['+', (a,b)=>a+b], ['-', (a,b)=>a-b], ['*', (a,b)=>a*b],
  ['/', (a,b)=>a/b], ['%', (a,b)=>a%b], ['min',Math.min], ['max',Math.max],
  ['<',(a,b)=>a<b], ['>',(a,b)=>a>b], ['<=',(a,b)=>a<=b], ['>=',(a,b)=>a>=b],
  ['==',(a,b)=>a===b], ['!=',(a,b)=>a!==b],
  ['AND',(a,b)=>!!a && !!b], ['OR',(a,b)=>!!a || !!b], ['NOT',a=>!a],
  ['XOR',(a,b)=>!!a!==!!b], ['IMPLIES',(a,b)=>!a || !!b]
]);

function validName(name) {
  return /^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(name) &&
    !['x','i'].includes(name) && !operations.has(name);
}

function simulate(program,start,steps,variables) {
  const tokens=program.trim().split(/\s+/);
  if (program.length>512 || tokens.length>64)
    throw Error('Use up to 64 tokens and 512 characters.');
  if (!variables || typeof variables!=='object' || Array.isArray(variables) ||
      Object.keys(variables).length>16 || Object.entries(variables).some(([name,v])=>
        !validName(name) || !(typeof v==='boolean' || Number.isFinite(v))))
    throw Error('Use up to 16 named numbers or booleans, e.g. variables {"A":true}. Names cannot be x, i or operators.');
  const series=[start];
  for (let i=1;i<=steps;i++) {
    const stack=[];
    for (const [index,token] of tokens.entries()) {
      const op=operations.get(token);
      let value;
      if (op) {
        const arity=token==='NOT'?1:2;
        if (stack.length<arity) throw Error('Missing operand at token '+(index+1)+' ('+token+'). Put operands first, e.g. 1 0 > or 1 NOT.');
        value=Number(op(...stack.splice(-arity)));
      } else if (token==='x') value=series.at(-1);
      else if (token==='i') value=i;
      else if (/^-?\d+(\.\d+)?$/.test(token)) value=Number(token);
      else if (Object.hasOwn(variables,token)) value=Number(variables[token]);
      else throw Error('Unknown token '+(index+1)+': '+token+'. Define variables or use postfix, e.g. 1 0 AND.');
      if (!Number.isFinite(value)) throw Error('Nonfinite result at step '+i+', token '+(index+1)+'. Check for division by zero or overflow.');
      stack.push(value);
    }
    if (stack.length!==1 || !operations.has(tokens.at(-1)))
      throw Error('Leave one result and finish with an operator, e.g. x 2 *.');
    series.push(stack[0]);
  }
  return series;
}

// The parent passes data on stdin. Never interpret it as JavaScript.
const input=readFileSync(0,'utf8');
try {
  const {program,start,steps,variables={}}=JSON.parse(input);
  if (!Number.isFinite(start) || !Number.isSafeInteger(steps) || steps<1 || steps>128)
    throw Error('Invalid initial value or step count.');
  writeSync(1,JSON.stringify({series:simulate(program,start,steps,variables)}));
} catch (error) {
  writeSync(1,JSON.stringify({error:error.message}));
}
