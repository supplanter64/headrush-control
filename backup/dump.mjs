import fs from 'node:fs';
const B='http://192.168.4.74/api/v1';
const ls=async(p,f)=>(await (await fetch(`${B}/object-method/Evil/API/FileAccess/ls`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({arguments:[p,f]})})).json()).methodReturnValue;
const tree={};
async function walk(p,depth){
  const files=await ls(p,1), dirs=await ls(p,0);
  const node={files,dirs:{}};
  if(depth<4) for(const d of dirs) node.dirs[d]=await walk(p?`${p}/${d}`:d,depth+1);
  else node.dirs=dirs;
  return node;
}
for(const top of await ls('',0)) tree[top]=await walk(top,0);
fs.writeFileSync('filetree.json',JSON.stringify(tree,null,1));
const sub=JSON.parse(fs.readFileSync('subtree.json','utf8'));
const vals={};for(const [p,o] of Object.entries(sub)) if(o.value!==undefined) vals[p]=o.value;
fs.writeFileSync('values.json',JSON.stringify(vals));
const meta={};for(const [p,o] of Object.entries(sub)) meta[p]=o.meta;
fs.writeFileSync('meta.json',JSON.stringify(meta));
const r=sub['/Evil/API/Rigs'].value, s=sub['/Evil/API/Setlists'].value;
fs.writeFileSync('rigs-index.json',JSON.stringify({ids:r.AllRigIds,names:r.AllRigNames,colors:r.AllRigColors,loaded:{id:r.loadedID,name:r.loadedName,dirty:r.dirty}},null,1));
fs.writeFileSync('setlists-index.json',JSON.stringify(s,null,1));
const count=n=>n.files.length+Object.values(n.dirs).reduce((a,d)=>a+(d.files?count(d):0),0);
for(const [k,v] of Object.entries(tree)) console.log(k,count(v));
console.log('rigs',r.AllRigIds.length,'loaded',r.loadedName,'dirty',r.dirty);
