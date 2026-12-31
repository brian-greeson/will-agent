import {readFileSync,writeSync} from 'node:fs';

// A closed numeric language. Programs cannot call host functions, allocate
// arbitrary objects, access files or branch outside the bounded step loop.
const operations=new Map([
  ['+', (a,b)=>a+b], ['-', (a,b)=>a-b], ['*', (a,b)=>a*b],
  ['/', (a,b)=>a/b], ['%', (a,b)=>a%b], ['min',Math.min], ['max',Math.max],
  ['<',(a,b)=>Number(a<b)], ['>',(a,b)=>Number(a>b)]
]);

function simulate(program,start,steps) {
  const tokens=program.trim().split(/\s+/);
  if (program.length>512 || tokens.length>64 || !operations.has(tokens.at(-1)))
    throw Error('End with an operation. Use up to 64 tokens and 512 characters.');
  const series=[start];
  for (let i=1;i<=steps;i++) {
    const stack=[];
    for (const token of tokens) {
      const op=operations.get(token);
      let value;
      if (op) {
        const b=stack.pop(),a=stack.pop();
        value=op(a,b);
      } else if (token==='x') value=series.at(-1);
      else if (token==='i') value=i;
      else if (/^-?\d+(\.\d+)?$/.test(token)) value=Number(token);
      if (!Number.isFinite(value)) throw Error('Invalid program, missing operand or nonfinite result.');
      stack.push(value);
    }
    if (stack.length!==1) throw Error('Leave exactly one result per step.');
    series.push(stack[0]);
  }
  return series;
}

// The parent passes data on stdin. Never interpret it as JavaScript.
const input=readFileSync(0,'utf8');
try {
  const {program,start,steps}=JSON.parse(input);
  if (!Number.isFinite(start) || !Number.isSafeInteger(steps) || steps<1 || steps>128)
    throw Error('Invalid initial value or step count.');
  writeSync(1,JSON.stringify({series:simulate(program,start,steps)}));
} catch (error) {
  writeSync(1,JSON.stringify({error:error.message}));
}
