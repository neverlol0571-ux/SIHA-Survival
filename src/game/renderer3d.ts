import * as THREE from "three";

export type RenderResource = { kind:string; x:number; z:number; remaining:number };
export type RenderStructure = { kind:string; x:number; z:number };
export type RenderPlayer = { playerId:string; position:{x:number;z:number} };
export type RenderBag = { id:string; x:number; z:number };

export type RendererWorld = {
  seed:number;
  position:()=>{x:number;z:number};
  biomeAt:(seed:number,x:number,z:number)=>string;
  resourceAt:(x:number,z:number)=>string;
  resources:()=>RenderResource[];
  structures:()=>RenderStructure[];
  players:()=>RenderPlayer[];
  droppedBags:()=>RenderBag[];
  insideBounds:(x:number,z:number)=>boolean;
  waterAt:(x:number,z:number)=>boolean;
  equipment:()=>{axe:number;pickaxe:number};
};

const colors:Record<string,number>={ocean:0x17445b,beach:0xbba477,forest:0x315b3c,plains:0x4c7544,rocklands:0x68676e,swamp:0x465b42,drylands:0x8c8056};

export class FirstPersonRenderer {
  private renderer:THREE.WebGLRenderer;
  private scene=new THREE.Scene();
  private camera=new THREE.PerspectiveCamera(76,1,.08,180);
  private terrain=new THREE.Group();
  private actors=new THREE.Group();
  private center="";
  private lastSeed=-1;
  private boundsKey="";
  private actorsDirty=true;
  private yaw=0;
  private pitch=0;
  private dragging=false;
  private previousX=0;
  private previousY=0;
  private disposed=false;
  private readonly ray=new THREE.Vector3();
  private smoothX=0;
  private smoothZ=0;
  private lastFrame=0;
  private bob=0;
  private readonly materials=new Map<string,THREE.MeshStandardMaterial>();
  private viewModel=new THREE.Group();
  private equipmentKey="";

  constructor(private readonly canvas:HTMLCanvasElement,private readonly world:RendererWorld){
    this.renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:"high-performance"});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.6));
    this.renderer.shadowMap.enabled=false;
    this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.scene.background=new THREE.Color(0x91a9b0);
    this.scene.fog=new THREE.Fog(0x91a9b0,24,82);
    this.camera.position.set(0,1.68,0);
    this.scene.add(new THREE.HemisphereLight(0xc9e4ff,0x35402c,2.1));
    const sun=new THREE.DirectionalLight(0xffe0b0,2.2);sun.position.set(-25,40,18);this.scene.add(sun);
    this.scene.add(this.terrain,this.actors);
    this.camera.add(this.viewModel);this.buildViewModel();
    this.bindLook();
    this.resize();
    this.renderer.setAnimationLoop(()=>this.frame());
    window.addEventListener("resize",this.resize);
  }

  private buildViewModel(){
    this.viewModel.clear();
    const arm=new THREE.Mesh(new THREE.CylinderGeometry(.075,.105,.52,8),new THREE.MeshStandardMaterial({color:0xb77d59,roughness:.9}));
    arm.rotation.z=-.42;arm.position.set(.36,-.38,-.58);this.viewModel.add(arm);
    const grip=new THREE.Mesh(new THREE.CylinderGeometry(.035,.045,.36,7),new THREE.MeshStandardMaterial({color:0x68462e}));
    grip.rotation.z=-.42;grip.position.set(.34,-.16,-.76);this.viewModel.add(grip);
    const gear=this.world.equipment();
    const key=gear.axe>0?"axe":gear.pickaxe>0?"pickaxe":"none";
    this.equipmentKey=key;
    if(key==="axe"){
      const head=new THREE.Mesh(new THREE.BoxGeometry(.3,.17,.075),new THREE.MeshStandardMaterial({color:0x929da2,metalness:.7,roughness:.3}));
      head.position.set(.31,-.02,-.77);head.rotation.z=-.25;this.viewModel.add(head);
    }else if(key==="pickaxe"){
      const head=new THREE.Mesh(new THREE.BoxGeometry(.38,.07,.07),new THREE.MeshStandardMaterial({color:0x929da2,metalness:.75,roughness:.28}));
      head.position.set(.31,-.02,-.77);head.rotation.z=-.12;this.viewModel.add(head);
      const point=new THREE.Mesh(new THREE.ConeGeometry(.045,.2,6),new THREE.MeshStandardMaterial({color:0x929da2,metalness:.8}));
      point.position.set(.51,-.02,-.77);point.rotation.z=-Math.PI/2;this.viewModel.add(point);
    }
  }

  private clearGroup(group:THREE.Group,disposeMaterials:boolean){
    group.traverse(object=>{const mesh=object as THREE.Mesh;if(!mesh.isMesh)return;mesh.geometry.dispose();if(disposeMaterials){const material=mesh.material;if(Array.isArray(material))material.forEach(item=>item.dispose());else material.dispose();}});
    group.clear();
  }

  private material(name:string):THREE.MeshStandardMaterial{
    let value=this.materials.get(name);
    if(!value){value=new THREE.MeshStandardMaterial({color:colors[name]??0x4c7544,roughness:.96});this.materials.set(name,value);}
    return value;
  }

  private prop(kind:string,x:number,z:number):THREE.Group{
    const group=new THREE.Group();group.position.set(x,0,z);
    if(kind==="wood"){
      const trunk=new THREE.Mesh(new THREE.CylinderGeometry(.11,.17,1.25,6),new THREE.MeshStandardMaterial({color:0x60432d}));
      trunk.position.y=.62;group.add(trunk);
      for(let i=0;i<3;i++){const crown=new THREE.Mesh(new THREE.ConeGeometry(.68-i*.1,1.25,7),new THREE.MeshStandardMaterial({color:i===0?0x285b38:0x367447}));crown.position.y=1.35+i*.45;group.add(crown);}
    }else if(kind==="stone"||kind==="metal_fragments"||kind==="scrap"){
      const rock=new THREE.Mesh(new THREE.DodecahedronGeometry(.48,0),new THREE.MeshStandardMaterial({color:kind==="stone"?0x888a91:kind==="metal_fragments"?0x788d99:0x8b6d50,metalness:kind==="metal_fragments"?.45:.08,roughness:.8}));
      rock.position.y=.35;rock.scale.set(1.1,.8,.9);group.add(rock);
    }else if(kind==="berries"){
      const bush=new THREE.Mesh(new THREE.IcosahedronGeometry(.42,1),new THREE.MeshStandardMaterial({color:0x356e42}));bush.position.y=.35;group.add(bush);
      for(let i=0;i<5;i++){const berry=new THREE.Mesh(new THREE.SphereGeometry(.055,6,6),new THREE.MeshStandardMaterial({color:0x9a4fbd}));const a=i*1.25;berry.position.set(Math.cos(a)*.3,.35+Math.sin(a)*.18,Math.sin(a)*.3);group.add(berry);}
    }else if(kind==="fiber"){
      for(let i=0;i<5;i++){const stem=new THREE.Mesh(new THREE.ConeGeometry(.055,.65,5),new THREE.MeshStandardMaterial({color:0x8ba65b}));stem.position.set(Math.sin(i*1.2)*.16,.3,Math.cos(i*1.2)*.16);group.add(stem);}
    }else if(kind==="campfire"){
      const flame=new THREE.Mesh(new THREE.ConeGeometry(.3,.75,7),new THREE.MeshStandardMaterial({color:0xff7b31,emissive:0xd43a0a,emissiveIntensity:1.2}));flame.position.y=.45;group.add(flame);
    }else{
      const box=new THREE.Mesh(new THREE.BoxGeometry(.8,.65,.65),new THREE.MeshStandardMaterial({color:kind==="recycler"?0x69747b:0x78563a,metalness:.25}));box.position.y=.33;group.add(box);
    }
    return group;
  }

  invalidate(){this.actorsDirty=true;}

  private rebuild(){
    const p=this.world.position(),cx=Math.floor(p.x/8)*8,cz=Math.floor(p.z/8)*8,key=cx+","+cz;
    const edge=[[-18,-18],[0,-18],[18,-18],[-18,0],[18,0],[-18,18],[0,18],[18,18]] as const;
    const boundsKey=edge.map(([dx,dz])=>this.world.insideBounds(cx+dx,cz+dz)?"1":"0").join("");
    const terrainChanged=key!==this.center||this.lastSeed!==this.world.seed||boundsKey!==this.boundsKey;
    if(!terrainChanged&&!this.actorsDirty)return;
    if(terrainChanged){
      this.center=key;this.lastSeed=this.world.seed;this.boundsKey=boundsKey;this.clearGroup(this.terrain,false);
    }
    this.clearGroup(this.actors,true);
    if(terrainChanged){
      const cells=new Map<string,THREE.Vector3[]>();
      for(let z=cz-18;z<=cz+18;z++)for(let x=cx-18;x<=cx+18;x++){
        const biome=this.world.insideBounds(x,z)?this.world.biomeAt(this.world.seed,x,z):"ocean";
        let positions=cells.get(biome);if(!positions){positions=[];cells.set(biome,positions);}
        positions.push(new THREE.Vector3(x,biome==="ocean"?-.18:0,z));
      }
      const geometry=new THREE.PlaneGeometry(1,1);
      const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI/2,0,0));
      const scale=new THREE.Vector3(1,1,1);
      for(const [biome,positions] of cells){
        const mesh=new THREE.InstancedMesh(geometry,this.material(biome),positions.length);
        const matrix=new THREE.Matrix4();
        positions.forEach((position,index)=>{matrix.compose(position,rotation,scale);mesh.setMatrixAt(index,matrix);});
        mesh.instanceMatrix.needsUpdate=true;mesh.frustumCulled=false;this.terrain.add(mesh);
      }
    }
    for(let z=Math.floor(p.z)-11;z<=Math.floor(p.z)+11;z++)for(let x=Math.floor(p.x)-11;x<=Math.floor(p.x)+11;x++){
      const kind=this.world.resourceAt(x,z);
      if(kind)this.actors.add(this.prop(kind,x,z));
      if(this.world.waterAt(x,z)){
        const pool=new THREE.Mesh(new THREE.CircleGeometry(.34,12),new THREE.MeshStandardMaterial({color:0x348eae,transparent:true,opacity:.8,roughness:.2}));
        pool.rotation.x=-Math.PI/2;pool.position.set(x+.5,.025,z+.5);this.actors.add(pool);
      }
    }
    for(const structure of this.world.structures())this.actors.add(this.prop(structure.kind,structure.x,structure.z));
    for(const player of this.world.players()){
      if(player.position.x===p.x&&player.position.z===p.z)continue;
      const avatar=new THREE.Group();avatar.position.set(player.position.x,0,player.position.z);
      const body=new THREE.Mesh(new THREE.CapsuleGeometry(.22,.85,3,7),new THREE.MeshStandardMaterial({color:0xb5a0e8}));body.position.y=.68;avatar.add(body);this.actors.add(avatar);
    }
    this.actorsDirty=false;
  }

  private bindLook(){
    this.canvas.addEventListener("pointerdown",e=>{this.dragging=true;this.previousX=e.clientX;this.previousY=e.clientY;this.canvas.setPointerCapture?.(e.pointerId);});
    this.canvas.addEventListener("pointermove",e=>{if(!this.dragging)return;const dx=e.clientX-this.previousX,dy=e.clientY-this.previousY;this.previousX=e.clientX;this.previousY=e.clientY;this.yaw-=dx*.004;this.pitch=Math.max(-1.15,Math.min(1.15,this.pitch-dy*.003));});
    const stop=()=>{this.dragging=false;};this.canvas.addEventListener("pointerup",stop);this.canvas.addEventListener("pointercancel",stop);this.canvas.addEventListener("pointerleave",stop);
  }

  interactionTarget():{x:number;z:number;kind:"resource"|"water"|"bag"|"none"}{
    const p=this.world.position();
    for(let distance=1;distance<=3;distance+=.5){
      const x=Math.floor(p.x+.5-Math.sin(this.yaw)*distance);
      const z=Math.floor(p.z+.5-Math.cos(this.yaw)*distance);
      if(this.world.resourceAt(x,z))return {x,z,kind:"resource"};
      if(this.world.waterAt(x,z))return {x,z,kind:"water"};
      if(this.world.droppedBags().some(bag=>bag.x===x&&bag.z===z))return {x,z,kind:"bag"};
    }
    return {x:p.x,z:p.z,kind:"none"};
  }

  direction(dx:number,dz:number):[number,number]{
    const forwardX=-Math.sin(this.yaw),forwardZ=-Math.cos(this.yaw),rightX=Math.cos(this.yaw),rightZ=-Math.sin(this.yaw);
    const x=rightX*dx+forwardX*(-dz),z=rightZ*dx+forwardZ*(-dz);
    if(Math.abs(x)>Math.abs(z))return [x>0?1:-1,0];
    return [0,z>0?1:-1];
  }

  private resize=()=>{
    if(this.disposed)return;const width=Math.max(1,this.canvas.clientWidth),height=Math.max(1,this.canvas.clientHeight);
    this.renderer.setSize(width,height,false);this.camera.aspect=width/height;this.camera.updateProjectionMatrix();
  };

  private frame(){
    if(this.disposed)return;
    this.rebuild();const gear=this.world.equipment(),key=gear.axe>0?"axe":gear.pickaxe>0?"pickaxe":"none";if(key!==this.equipmentKey)this.buildViewModel();const p=this.world.position();
    if(this.lastFrame===0){this.smoothX=p.x+.5;this.smoothZ=p.z+.5;}
    const now=performance.now(),dt=this.lastFrame?Math.min((now-this.lastFrame)/1000,.05):.016;this.lastFrame=now;
    this.smoothX+=(p.x+.5-this.smoothX)*Math.min(1,dt*12);this.smoothZ+=(p.z+.5-this.smoothZ)*Math.min(1,dt*12);
    this.bob+=(Math.abs(this.smoothX-(p.x+.5))+Math.abs(this.smoothZ-(p.z+.5)))*dt*8;
    this.camera.position.set(this.smoothX,1.68+Math.sin(this.bob)*.018,this.smoothZ);
    this.camera.rotation.order="YXZ";this.camera.rotation.set(this.pitch,this.yaw,0);
    this.renderer.render(this.scene,this.camera);
  }

  dispose(){this.disposed=true;this.renderer.setAnimationLoop(null);window.removeEventListener("resize",this.resize);this.renderer.dispose();}
}
