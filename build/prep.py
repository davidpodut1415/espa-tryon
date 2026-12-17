import cv2, numpy as np, json, base64, sys
src=sys.argv[1]; out=sys.argv[2]
im=cv2.imread(src)
mask=(np.abs(im.astype(int)-255).max(axis=2)>28).astype(np.uint8)*255
mask=cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((9,9),np.uint8))
n,lab,st,cen=cv2.connectedComponentsWithStats(mask)
shoes={}
specs={'R':dict(comp_x=175,crop=(165,530,55,1035)),'L':dict(comp_x=594,crop=(585,945,50,1036))}
res={}
for key,sp in specs.items():
    i=[k for k in range(1,n) if st[k,4]>5000 and abs(st[k,0]-sp['comp_x'])<5][0]
    x,y,w,h,_=st[i]
    cx=x+w/2; cy=y+h/2
    m=(lab==i).astype(np.uint8)*255
    cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
    c=max(cs,key=cv2.contourArea)
    c=cv2.approxPolyDP(c,1.6,True)[:,0,:].astype(float)
    # photo px -> local: x=cx-px, y=py-cy  (rotate 180deg so toe is +y)
    loc=np.stack([cx-c[:,0], c[:,1]-cy],1)
    # ensure CCW in local frame
    a=0.5*np.sum(loc[:,0]*np.roll(loc[:,1],-1)-np.roll(loc[:,0],-1)*loc[:,1])
    if a<0: loc=loc[::-1]
    x0,x1,y0,y1=sp['crop']
    crop=im[y0:y1,x0:x1]
    crop=cv2.rotate(crop,cv2.ROTATE_180)
    ok,buf=cv2.imencode('.jpg',crop,[cv2.IMWRITE_JPEG_QUALITY,86])
    open(f'tex_{key}.jpg','wb').write(buf.tobytes())
    res[key]=dict(contour=np.round(loc,1).tolist(),
        tex=dict(x0=float(cx-x1),y0=float(y0-cy),w=float(x1-x0),h=float(y1-y0)),
        length=float(h),width=float(w),
        jpg='data:image/jpeg;base64,'+base64.b64encode(buf.tobytes()).decode())
    print(key,len(loc),'pts',w,h,len(buf)//1024,'KB')
# vamp polyline for R (photo A px) -> local
vampA=[(178,470),(230,455),(275,438),(330,428),(400,430),(450,425),(490,412),(510,404)]
cxA=175+345/2; cyA=67+957/2
res['vampR']=[[cxA-px,py-cyA] for px,py in vampA]
res['buckleR']=[cxA-212,430-cyA]
res['PXLEN']=957.0
json.dump(res,open(out,'w'))
