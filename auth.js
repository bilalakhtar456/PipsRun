const express=require('express'),mongoose=require('mongoose'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken');
const User=mongoose.model('User',new mongoose.Schema({
  name:{type:String,required:true},
  username:{type:String,required:true,unique:true},
  email:{type:String,required:true,unique:true},
  password:{type:String,required:true}
},{timestamps:true}));
const router=express.Router(),tries=new Map();
router.use(express.json({limit:'5kb'}));
router.use((req,res,next)=>{
  const n=(tries.get(req.ip)||0)+1;tries.set(req.ip,n);
  n>30?res.status(429).json({error:'Too many attempts. Try again in 15 minutes.'}):next();
});
setInterval(()=>tries.clear(),15*60000).unref();
const str=v=>typeof v==='string'?v.trim():'';
const send=(res,u)=>res.json({username:u.username,token:jwt.sign({id:String(u._id),username:u.username},process.env.JWT_SECRET,{expiresIn:'7d'})});

router.post('/signup',async(req,res)=>{
  const b=req.body||{},name=str(b.name),username=str(b.username).toLowerCase(),email=str(b.email).toLowerCase(),password=typeof b.password==='string'?b.password:'';
  if(!name||name.length>40)return res.status(400).json({error:'Enter your name (up to 40 characters).'});
  if(!/^[a-z0-9_]{3,16}$/.test(username))return res.status(400).json({error:'Username: 3-16 letters, numbers or _.'});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'Enter a valid email.'});
  if(password.length<8||password.length>72)return res.status(400).json({error:'Password: 8 to 72 characters.'});
  try{send(res,await User.create({name,username,email,password:await bcrypt.hash(password,10)}))}
  catch(e){
    if(e.code===11000)return res.status(409).json({error:(e.keyPattern?.email?'Email':'Username')+' is already taken.'});
    console.error(e.message);res.status(500).json({error:'Signup failed. Try again.'});
  }
});
router.post('/login',async(req,res)=>{
  const b=req.body||{};
  try{
    const u=await User.findOne({email:str(b.email).toLowerCase()});
    if(!u||typeof b.password!=='string'||!await bcrypt.compare(b.password,u.password))return res.status(401).json({error:'Wrong email or password.'});
    send(res,u);
  }catch(e){console.error(e.message);res.status(500).json({error:'Login failed. Try again.'})}
});
module.exports={router,User};
