import { describe, expect, it } from "vitest";
import { assignmentConfig, assignmentWindow, rulesChanged, validFile, validateAnswers } from "./config";
import type { AssignmentAnswers, AssignmentConfig } from "./contract";

const config: AssignmentConfig = {
  schemaVersion: 2, dueAt:"2026-12-20T15:59:00.000Z", maxScore:100, materials:[],
  fields:[
    {id:"name", type:"short", required:true, label:"名称", maxLength:10},
    {id:"group", type:"multiple", required:false, label:"类型", options:["讲解","操作"]},
    {id:"link", type:"link", required:false, label:"作品链接"},
    {id:"ppt", type:"file", required:true, label:"演示课件", extensions:["ppt","pptx"],maxMiB:20,maxFiles:1},
  ],
};
describe("assignment collection contract",()=>{
  it("preserves the old required text field and has no implicit deadline",()=>{
    expect(assignmentConfig({schemaVersion:1,content:"写作"})).toMatchObject({fields:[{id:"answer",required:true,type:"long"}],dueAt:null});
  });
  it("validates the window at its exclusive boundary and never shortens a class extension",()=>{
    const deadline = new Date(config.dueAt!);
    const later = new Date(+deadline+60_000);
    expect(assignmentWindow(config.dueAt,null,deadline).expired).toBe(true);
    expect(assignmentWindow(config.dueAt,later,deadline)).toMatchObject({expired:false,extended:true});
    expect(assignmentWindow(later.toISOString(),deadline,deadline)).toMatchObject({expired:false,extended:false});
    expect(assignmentWindow(null,later,later)).toEqual({extended:false,dueAt:null,expired:false});
  });
  it("keeps unfinished drafts separate from formal validation",()=>{
    expect(validateAnswers(config.fields,{link:"https://"},false)).toBeNull();
    expect(validateAnswers(config.fields,{name:"一"},true)).toContain("演示课件");
    expect(validateAnswers(config.fields,{name:"一",ppt:["f"]},true)).toBeNull();
    expect(validateAnswers(config.fields,{name:"一",ppt:["f"],link:"javascript:void(0)"},true)).toContain("网址");
  });
  it("rejects invalid values, duplicate fields, and unsupported attachments",()=>{
    const invalidAnswers: AssignmentAnswers[] = [
      {ppt:["f","g"]}, {group:["讲解","讲解"]}, {group:["其他"]}, {ppt:"f"}, {unknown:"f"},
    ];
    for(const invalid of invalidAnswers){
      expect(validateAnswers(config.fields,invalid,false)).toBeTruthy();
    }
    expect(()=>assignmentConfig({...config,fields:[...config.fields,config.fields[0]]})).toThrow();
    const file = config.fields[3];
    expect(validFile(file,"课件.PPTX",20*1024*1024)).toBe(true);
    expect(validFile(file,"课件.pptx",20*1024*1024+1)).toBe(false);
    expect(validFile(file,"课件.pdf",12)).toBe(false);
    expect(()=>assignmentConfig({...config,fields:[{...file,maxMiB:101}]})).toThrow();
  });
  it("allows timing updates without changing collection rules",()=>{
    expect(rulesChanged(config,{...config,dueAt:null})).toBe(false);
    expect(rulesChanged(config,{...config,maxScore:20})).toBe(true);
    expect(rulesChanged(config,{...config,fields:config.fields.slice(1)})).toBe(true);
  });
});
