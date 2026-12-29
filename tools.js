import {exploration} from './tools/explore.js';
import {inspectRuntime} from './tools/runtime.js';
import {model} from './inference.js';

const text={type:'string'};
const id={type:'integer',minimum:1};
const weight={type:'number',minimum:0,maximum:1e6};
const impact={type:'number',minimum:0,maximum:1};

function tool(name,description,properties,required,run) {
  return {name,description,parameters:{type:'object',properties,required,additionalProperties:false},execute:run};
}

// Validate the flat schemas we expose before invoking any action.
function validate({required=[],properties},args) {
  if (!args || typeof args!=='object' || Array.isArray(args)) throw Error('Expected an object.');
  for (const key of required) if (!Object.hasOwn(args,key)) throw Error('Missing '+key);
  for (const [key,value] of Object.entries(args)) {
    if (!Object.hasOwn(properties,key)) throw Error('Unknown argument: '+key);
    const {type,minimum,maximum,minLength}=properties[key];
    if (type==='integer' ? !Number.isSafeInteger(value) : type && typeof value!==type)
      throw Error('Expected '+type+' for '+key);
    if (type==='string' && value.length<minLength || typeof value==='number' &&
        (!Number.isFinite(value) || value<minimum || value>maximum)) throw Error('Invalid '+key);
  }
}

export async function executeTool(tools,call) {
  let content;
  try {
    const tool=tools.find(t=>t.name===call.function.name);
    if (!tool) throw Error('Unknown tool.');
    const args=JSON.parse(call.function.arguments);
    validate(tool.parameters,args);
    const result=await tool.execute(args);
    content=typeof result==='string' ? result : JSON.stringify(result);
  } catch(error) { content='Tool error: '+error.message; }
  if (content.length>10000) content=content.slice(0,10000)+'\n[truncated]';
  return {role:'tool',tool_call_id:call.id,content};
}

export function createTools(memory,communicate) {
  let thisTurn;
  const tools=[
    tool('communicate','Deliberately send a message to Brian in the local terminal.',
      {message:{type:'string',minLength:1}},['message'],({message})=>{
        communicate(message);
        return 'Sent.';
      }),
    tool('remember','Save an experience. Name the person involved (e.g. Brian or Will) so ownership is clear. Rate impact from 0 to 1, including emotional significance.',
      {content:text,impact,source:text},['content'],
      a=>memory.remember(a.content,a.impact,a.source)),
    tool('review_history','Follow memories from the best query match or a starting memory id until recall fades.',
      {query:text,start:id},[],a=>memory.review(a.query,a.start)),
    tool('recall','Search by words, browse with no query, or inspect one memory and its links by id.',
      {query:text,id,limit:{type:'integer',minimum:1,maximum:20}},[],
      a=>a.id ? memory.get(a.id) : memory.recall(a.query,a.limit)),
    tool('reinforce','Strengthen a memory you meaningfully used. Browsing alone does not strengthen it.',
      {id},['id'],a=>memory.reinforce(a.id)),
    tool('revise','Edit a memory or its source note. Omitted fields stay unchanged.',
      {id,content:text,impact,strength:weight,source:text},['id'],
      a=>memory.revise(a.id,a.content,a.impact,a.strength,a.source)),
    tool('forget','Delete a curated memory and its links. Manual snapshots remain.',
      {id},['id'],a=>memory.forget(a.id)),
    tool('associate','Link two memories. Strength is 0–1. Zero removes the link.',
      {a:id,b:id,strength:impact},['a','b'],({a,b,strength})=>memory.associate(a,b,strength)),
    tool('set_state','Define or change your own persistent internal variable.',
      {key:text,value:{description:'Any JSON value'}},['key','value'],a=>memory.setState(a.key,a.value)),
    tool('remove_state','Remove one of your internal variables.',{key:text},['key'],a=>memory.removeState(a.key)),
    tool('configure_memory',
      'Inspect with no arguments or change selected settings. Experience advances by step per cognitive cycle. Override with thisTurn for this cycle only. Fractions and zero are valid. Decay uses only experience. Adjust reinforcement, association and impact weights, spontaneous recall count, words to ignore and fade (0–1, minimum fraction of peak accessibility during review).',
      {thisTurn:weight,step:weight,decay:weight,reinforcement:weight,association:weight,impact:weight,
        fade:impact,spontaneous:{type:'integer',minimum:0,maximum:10},ignore:text},[],
      ({thisTurn:amount,...patch})=>{
        const settings=Object.keys(patch).length ? memory.configure(patch) : memory.inspect().settings;
        thisTurn=amount??thisTurn;
        return {...settings,thisTurn:thisTurn??settings.step};
      }),
    ...exploration(import.meta.dirname),
    tool('inspect_runtime','Inspect your model, inference settings, context, tools and hardware usage.',
      {},[],()=>inspectRuntime(model,tools))
  ];
  return {tools,advance(){
    memory.experience(thisTurn);
    thisTurn=undefined;
  }};
}
