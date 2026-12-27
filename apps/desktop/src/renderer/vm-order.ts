/** Natural alphanumeric order: VM 2 precedes VM 10, regardless of letter case. */
const collator = new Intl.Collator('pt-BR',{numeric:true,sensitivity:'base'});
export function compareVmNames(a:{name:string;id:string},b:{name:string;id:string}){
  return collator.compare(a.name,b.name)||a.name.localeCompare(b.name,'pt-BR')||a.id.localeCompare(b.id);
}
